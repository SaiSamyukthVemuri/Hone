// 0669: the 30 days' notice before the platform fee: operator only, once for each owner, and the day comes from the emails themselves.
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool, seedMember, verifyAuthUser, type SeededStudio } from "./helpers/harness";
import { seedEligibleQuickCheckoutScenario } from "./helpers/payment-seed";
import { mail, OPERATOR } from "./helpers/studio-offers";

afterAll(closePool);
const op = [OPERATOR.id, OPERATOR.email];
const W = "v-notice-test";
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p)).rows[0];
type Queued = { status: string; messages: { id: string; state: string }[] };
const queue = async (studio: string, to: string[], over: { wording?: string; text?: string } = {}) =>
  (await one("select public.queue_platform_fee_notice($1,50,$2,$3,$4,$5) as r", [studio, over.wording ?? W, JSON.stringify(to.map((t) => ({ ...mail(t), ...(over.text ? { text: over.text } : {}) }))), ...op])).r as Queued;
const record = async (studio: string, lookedUp = false) => (await one("select public.record_platform_fee_notice($1,$2,$3,$4) as r", [studio, lookedUp, ...op])).r as { status: string; told_on?: string };
const claim = async (id: string | null) => (await one("select public.claim_studio_message($1) as r", [id])).r as { id: string; lease: string } | null;
const send = async (id: string, outcome = "sent") => {
  const m = (await claim(id))!;
  return (await one("select public.finish_studio_message($1,$2,$3,'re_fee',null) as r", [m.id, m.lease, outcome])).r as string;
};
const arrive = async (id: string, state = "delivered") => expect((await one("select public.record_terms_notice_delivery($1,'re_fee',$2,null) as r", [id, state])).r).toBe(true);
const setting = (studio: string) => one("select enabled, fee_bps, wording_version, owner_told_on::text as told from public.studio_platform_fee_settings where studio_id=$1", [studio]);
const enable = async (studio: string) => (await one("select public.set_studio_platform_fee($1,true,50,'op','test','ref') as r", [studio])).r as string;
const daysBack = (studio: string, days: number) => adminQuery("update public.hone_studio_messages set last_attempt_at = now() - make_interval(days => $2) where studio_id=$1 and kind='platform_fee_notice'", [studio, days]);

async function studio(taken = true) {
  const sc = await seedEligibleQuickCheckoutScenario({ attempt: "succeeded" });
  if (taken) await adminQuery("update public.payment_charge_attempts a set stripe_livemode = true, stripe_account_id = coalesce(a.stripe_account_id, s.stripe_account_id) from public.studio_payment_settings s where s.studio_id = a.studio_id and a.studio_id=$1", [sc.studioId]);
  const user = (await one("select user_id from public.practitioners where id=$1", [sc.practitionerId])).user_id as string;
  await verifyAuthUser(user);
  return { id: sc.studioId, owner: sc.practitionerId, user, to: (await one("select lower(email) as email from auth.users where id=$1", [user])).email as string };
}
async function second(s: Awaited<ReturnType<typeof studio>>) {
  const member = await seedMember({ studioId: s.id } as SeededStudio, "co-owner");
  await verifyAuthUser(member.userId);
  await adminQuery("update public.practitioners set role='owner' where user_id=$1", [member.userId]);
  return (await one("select lower(email) as email from auth.users where id=$1", [member.userId])).email as string;
}

describe("queueing", () => {
  it("prepares the fee and never enables it, and two presses at once make one email for each owner", async () => {
    const s = await studio(), other = await second(s);
    const both = await Promise.all([queue(s.id, [s.to, other]), queue(s.id, [other, s.to])]);
    for (const r of both) expect(r).toMatchObject({ status: "queued", messages: [{ state: "pending" }, { state: "pending" }] });
    expect(new Set(both.flatMap((r) => r.messages.map((m) => m.id))).size).toBe(2);
    expect(await setting(s.id)).toEqual({ enabled: false, fee_bps: 50, wording_version: W, told: null });
  });
  it("is refused for a studio without a card payment, for other people than its owners, with draft words, and for an exempt studio, and saves nothing", async () => {
    const fresh = await studio(false), s = await studio();
    expect(await queue(fresh.id, [fresh.to])).toEqual({ status: "not_needed" });
    expect(await queue(s.id, ["somebody@harness.local"])).toEqual({ status: "changed" });
    const other = await second(s);
    expect(await queue(s.id, [s.to])).toEqual({ status: "changed" });
    expect(await queue(s.id, [s.to, other], { wording: "draft-x" })).toEqual({ status: "refused_draft_wording" });
    await adminQuery("select public.set_studio_platform_fee_exemption($1,true,'op','test')", [s.id]);
    expect(await queue(s.id, [s.to, other])).toEqual({ status: "refused_exempt" });
    expect((await one("select count(*)::int as n from public.hone_studio_messages where studio_id = any($1) and kind='platform_fee_notice'", [[s.id, fresh.id]])).n).toBe(0);
    expect(await setting(s.id)).toBeUndefined();
  });
  it("the worker never takes one, a waiting one gives way to a new text, and only a refused or bounced one is tried again", async () => {
    const s = await studio(), { messages: [old] } = await queue(s.id, [s.to]);
    for (let next = await claim(null); next; next = await claim(null)) expect(next.id).not.toBe(old.id);
    const { messages: [now] } = await queue(s.id, [s.to], { text: "another day" });
    expect(now.id).not.toBe(old.id);
    expect(await claim(old.id)).toBeNull();
    expect(await send(now.id, "uncertain")).toBe("uncertain");
    expect((await queue(s.id, [s.to], { text: "a third day" })).messages).toEqual([{ id: now.id, state: "uncertain" }]);
    const t = await studio(), first = (await queue(t.id, [t.to])).messages[0];
    await send(first.id);
    expect((await one("select public.record_terms_notice_delivery($1,'re_fee','bounced','bounced') as r", [first.id])).r).toBe(true);
    const again = (await queue(t.id, [t.to])).messages;
    expect(again).toMatchObject([{ state: "pending" }]);
    expect(again[0].id).not.toBe(first.id);
  });
});

describe("recording the day", () => {
  it("needs the email of every owner, takes the day it was sent, and the check of 0597 then uses it", async () => {
    const s = await studio(), other = await second(s);
    expect(await record(s.id)).toEqual({ status: "not_prepared" });
    const { messages } = await queue(s.id, [s.to, other]);
    await send(messages[0].id);
    await arrive(messages[0].id);
    expect(await record(s.id)).toEqual({ status: "not_all" });
    await send(messages[1].id);
    expect(await record(s.id)).toEqual({ status: "not_all" });
    await arrive(messages[1].id, "bounced");
    expect(await record(s.id, true)).toEqual({ status: "not_all" });
    const again = (await queue(s.id, [s.to, other])).messages.find((m) => m.state === "pending")!;
    await send(again.id);
    await arrive(again.id);
    await daysBack(s.id, 30);
    const { status, told_on } = await record(s.id);
    expect(status).toBe("recorded");
    expect(told_on).toBe((await one("select ((now() - interval '30 days') at time zone 'utc')::date::text as d")).d);
    expect(await setting(s.id)).toEqual({ enabled: false, fee_bps: 50, wording_version: W, told: told_on });
    expect(await enable(s.id)).toBe("refused_not_accepted");
    expect((await one("select public.accept_studio_platform_fee($1,$2,50,$3) as r", [s.id, s.owner, W])).r).toBe("ok");
    expect(await enable(s.id)).toBe("refused_notice");
  });
  it("31 days after the email the fee can be switched on, and then neither command touches it", async () => {
    const s = await studio(), { messages: [m] } = await queue(s.id, [s.to]);
    await send(m.id);
    await daysBack(s.id, 31);
    expect(await record(s.id)).toEqual({ status: "not_all" });
    const both = await Promise.all([record(s.id, true), record(s.id, true)]);
    expect(both.map((r) => r.status).sort()).toEqual(["already_told", "recorded"]);
    const audit = await adminQuery("select metadata::text as d from public.admin_action_events where studio_id=$1 and action='platform_fee_notice_recorded'", [s.id]);
    expect(audit.rows.map((r) => r.d)).toEqual([expect.stringContaining('"looked_up_by_operator": true')]);
    expect(await queue(s.id, [s.to])).toEqual({ status: "already_told" });
    await adminQuery("select public.accept_studio_platform_fee($1,$2,50,$3)", [s.id, s.owner, W]);
    expect(await enable(s.id)).toBe("ok");
    expect(await record(s.id)).toEqual({ status: "already_on" });
    expect(await queue(s.id, [s.to], { wording: "v-later" })).toEqual({ status: "already_on" });
    expect((await setting(s.id)).enabled).toBe(true);
  });
  it.each(["uncertain", "failed", "retry"])("an email that ended as %s never counts as told", async (outcome) => {
    const s = await studio(), { messages: [m] } = await queue(s.id, [s.to]);
    await send(m.id, outcome);
    expect(await record(s.id, true)).toEqual({ status: "not_all" });
  });
});

it("only the server may call the two commands", async () => {
  const s = await studio();
  for (const role of ["anon", "authenticated"] as const) {
    await expect(asRole(role, (q) => q("select public.queue_platform_fee_notice($1,50,'v','[]',$2,$3)", [s.id, ...op]))).rejects.toThrow(/permission denied/);
    await expect(asRole(role, (q) => q("select public.record_platform_fee_notice($1,false,$2,$3)", [s.id, ...op]))).rejects.toThrow(/permission denied/);
  }
});
