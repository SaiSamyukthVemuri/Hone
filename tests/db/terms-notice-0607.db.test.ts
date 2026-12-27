// 0607 and 0668: one email about new Terms for each address and version, started only by an operator, never by the worker.
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, closePool, seedMember, seedStudio, verifyAuthUser, type SeededStudio } from "./helpers/harness";
import { accepted, created, details, mail, OPERATOR, terms } from "./helpers/studio-offers";

afterAll(closePool);
const op = [OPERATOR.id, OPERATOR.email];
type Item = { studio_id: string; user_id: string; again?: boolean; payload: ReturnType<typeof mail> };
type Queued = { status: string; messages: { id: string; state: string; same: boolean }[] };
type Person = { role: string; user_id: string; email: string; active: boolean; confirmed: boolean; blocked: boolean; first_name: string | null; display_name: string; accepted_on: string; left_out: boolean | null };
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p)).rows[0];
// A made-up version for each test, so the tests never meet each other's rows.
let used = 0;
const version = () => "21" + String(10 + Math.floor(used / 28)).padStart(2, "0") + "-01-" + String((used++ % 28) + 1).padStart(2, "0");
const queue = async (v: string, items: Item[]) => (await one("select public.queue_terms_notices($1,$2,$3,$4) as r", [v, JSON.stringify(items), ...op])).r as Queued;
const claim = async (id: string | null) => (await one("select public.claim_studio_message($1) as r", [id])).r as { id: string; lease: string } | null;
const finish = async (m: { id: string; lease: string }, outcome: string, provider: string | null = "re_test") =>
  (await one("select public.finish_studio_message($1,$2,$3,$4,null) as r", [m.id, m.lease, outcome, provider])).r as string | null;
const state = async (id: string) => (await one("select state from public.hone_studio_messages where id=$1", [id])).state as string;
const count = async (v: string) => (await one("select count(*)::int as n from public.hone_studio_messages where terms_version=$1 and error_code is distinct from 'replaced'", [v])).n as number;
async function owned(tag: string): Promise<{ s: SeededStudio; item: Item; to: string }> {
  const s = await seedStudio(tag);
  await verifyAuthUser(s.userId);
  const to = (await one("select email from auth.users where id=$1", [s.userId])).email as string;
  return { s, to, item: { studio_id: s.studioId, user_id: s.userId, payload: mail(to) } };
}
const choose = async (users: string[], leftOut: boolean) => (await one("select public.choose_terms_notice($1,$2,$3,$4) as r", [users, leftOut, ...op])).r as string;
const moveTo = async (user: string, email: string) => { await adminQuery("update auth.users set email=$2 where id=$1", [user, email]); };
const facts = async (studio: string) => ((await one("select public.terms_notice_studios() as r")).r as { id: string; arrangement: string | null; invited: boolean; people: Person[] }[]).find((row) => row.id === studio)!;

describe("once for each address and version", () => {
  it("a second press and two presses at the same moment make one row for each address", async () => {
    const a = await owned("tn-a"), b = await owned("tn-b"), v = version();
    const both = await Promise.all([queue(v, [a.item, b.item]), queue(v, [b.item, a.item]), queue(v, [a.item, b.item])]);
    for (const r of both) expect(r).toMatchObject({ status: "queued", messages: [{ state: "pending", same: true }, { state: "pending", same: true }] });
    expect(new Set(both.flatMap((r) => r.messages.map((m) => m.id))).size).toBe(2);
    expect(await count(v)).toBe(2);
    expect((await one("select count(*)::int as n from public.admin_action_events where action='terms_notice_queued' and target_id=$1", [v])).n).toBe(3);
  });

  it("two logins of one mailbox, and a login whose address changed, are one person", async () => {
    const a = await owned("tn-plus-a"), b = await owned("tn-plus-b"), v = version(), box = "jane-" + a.s.studioId.slice(0, 8);
    await moveTo(a.s.userId, box + "+one@harness.local");
    await moveTo(b.s.userId, box + "+two@harness.local");
    const at = (o: typeof a, to: string): Item => ({ ...o.item, payload: mail(to) });
    const both = await Promise.all([queue(v, [at(a, box + "+one@harness.local")]), queue(v, [at(b, box + "+two@harness.local")])]);
    expect(await count(v)).toBe(1);
    expect(both.map((r) => r.status)).toEqual(["queued", "queued"]);
    await moveTo(a.s.userId, box + "-new@harness.local");
    const c = await owned("tn-moved"), w = version(), moved = at(c, box + "-moved@harness.local");
    const { messages: [first] } = await queue(w, [c.item]);
    await finish((await claim(first.id))!, "sent", "re_moved");
    await moveTo(c.s.userId, moved.payload.to);
    expect(await queue(w, [moved])).toMatchObject({ status: "queued", messages: [{ id: first.id, state: "sent", same: false }] });
    expect(await count(w)).toBe(1);
  });

  it("one that still waits gives way to the new address or name, also after a refusal for now, and is never taken again", async () => {
    const a = await owned("tn-waits"), v = version();
    const { messages: [old] } = await queue(v, [a.item]);
    await finish((await claim(old.id))!, "retry", null);
    await moveTo(a.s.userId, "moved-" + a.to);
    const next = { ...a.item, payload: { ...mail("moved-" + a.to), text: "Hi new name" } };
    const both = await Promise.all([queue(v, [next]), queue(v, [next])]);
    const id = both[0].messages[0].id;
    expect(id).not.toBe(old.id);
    for (const r of both) expect(r).toEqual({ status: "queued", messages: [{ id, state: "pending", same: true }] });
    expect(await one("select state, error_code from public.hone_studio_messages where id=$1", [old.id])).toEqual({ state: "failed", error_code: "replaced" });
    expect(await claim(old.id)).toBeNull();
    expect(await count(v)).toBe(1);
  });

  it.each(["sending", "sent", "uncertain", "failed"])("one that is %s never gives way", async (end) => {
    const a = await owned("tn-stays-" + end), v = version(), { messages: [m] } = await queue(v, [a.item]);
    const taken = (await claim(m.id))!;
    if (end !== "sending") await finish(taken, end, end === "sent" ? "re_stays" : null);
    expect(await queue(v, [{ ...a.item, payload: { ...a.item.payload, text: "Other words" } }])).toMatchObject({ messages: [{ id: m.id, state: end, same: false }] });
    expect(await count(v)).toBe(1);
  });

  it("a waiting row of one login does not go out when another login of the person already has the email", async () => {
    const a = await owned("tn-two-a"), b = await owned("tn-two-b"), v = version(), box = "two-" + a.s.studioId.slice(0, 8);
    await moveTo(b.s.userId, box + "+b@harness.local");
    const { messages } = await queue(v, [a.item, { ...b.item, payload: mail(box + "+b@harness.local") }]);
    const forA = (await one("select id from public.hone_studio_messages where terms_version=$1 and terms_user_id=$2", [v, a.s.userId])).id as string;
    await finish((await claim(forA))!, "sent", "re_two");
    await moveTo(a.s.userId, box + "+a@harness.local");
    const answer = await queue(v, [{ ...a.item, payload: mail(box + "+a@harness.local") }]);
    expect(answer.messages).toMatchObject([{ id: forA, state: "sent" }]);
    expect(await state(messages.find((m) => m.id !== forA)!.id)).toBe("failed");
  });

  it("another publish day: who may have the earlier email needs a clear choice, who surely has not does not", async () => {
    for (const [end, needsChoice] of [["sent", true], ["uncertain", true], ["failed", false]] as const) {
      const a = await owned("tn-day-" + end), { messages: [m] } = await queue(version(), [a.item]), next = version();
      await finish((await claim(m.id))!, end, end === "sent" ? "re_day" : null);
      expect((await queue(next, [a.item])).status, end).toBe(needsChoice ? "changed" : "queued");
      expect((await queue(next, [{ ...a.item, again: true }])).status).toBe("queued");
      expect(await count(next)).toBe(1);
    }
  });

  it("negative control: without the unique indexes the same person can stand there twice, with them never", async () => {
    const a = await owned("tn-control"), v = version();
    const twice = async (q: (sql: string, p?: unknown[]) => Promise<unknown>) => {
      for (const to of [a.to, a.to.toUpperCase()]) {
        await q("insert into public.hone_studio_messages(studio_id,kind,terms_version,terms_user_id,recipient,payload,created_by,created_by_email) values ($1,'terms_notice',$2,$3,$4,$5,$6,$7)", [a.s.studioId, v, a.s.userId, to, mail(to), ...op]);
      }
    };
    await expect(twice((sql, p) => adminQuery(sql, p))).rejects.toThrow(/hone_studio_messages_terms_(once|person)/);
    const insert = "insert into public.hone_studio_messages(studio_id,kind,terms_version,terms_user_id,recipient,payload,created_by,created_by_email) values ($1,'terms_notice',$2,$3,$4,$5,$6,$7)";
    await expect(adminQuery(insert, [a.s.studioId, v, randomUUID(), a.to, mail(a.to), ...op])).rejects.toThrow(/terms_once/);
    await expect(adminQuery(insert, [a.s.studioId, v, a.s.userId, "other@example.test", mail("other@example.test"), ...op])).rejects.toThrow(/terms_person/);
    let rows = 0;
    await expect(adminTx(async (q) => {
      await q("delete from public.hone_studio_messages where false");
      await q("drop index public.hone_studio_messages_terms_once");
      await q("drop index public.hone_studio_messages_terms_person");
      await twice(q);
      rows = (await q("select count(*)::int as n from public.hone_studio_messages where terms_version=$1", [v])).rows[0].n;
      throw new Error("undo");
    })).rejects.toThrow("undo");
    expect(rows).toBeGreaterThanOrEqual(2);
  });

  it("two operators at once: one of them gets the row to send, the other nothing", async () => {
    const a = await owned("tn-race"), { messages: [m] } = await queue(version(), [a.item]);
    const got = (await Promise.all([claim(m.id), claim(m.id), claim(m.id)])).filter(Boolean);
    expect(got).toHaveLength(1);
    expect(await finish(got[0]!, "sent")).toBe("sent");
    expect(await claim(m.id)).toBeNull();
  });

  it("another version is another email", async () => {
    const a = await owned("tn-text"), v = version();
    const { messages: [m] } = await queue(v, [a.item]);
    expect((await queue(version(), [a.item])).messages[0].id).not.toBe(m.id);
  });
});

describe("nothing sends or repeats one by itself", () => {
  it("the worker never takes one, but still takes an invitation", async () => {
    const a = await owned("tn-worker"), { messages: [m] } = await queue(version(), [a.item]);
    await adminQuery("update public.hone_studio_messages set next_attempt_at='2000-01-01' where id=$1", [m.id]);
    const invitation = (await created(details())).message!;
    const taken: string[] = [];
    for (let c = await claim(null); c; c = await claim(null)) { taken.push(c.id); await finish(c, "sent"); }
    expect(taken).toContain(invitation);
    expect(taken).not.toContain(m.id);
    expect(await state(m.id)).toBe("pending");
  });

  it("a crash in between and an unknown answer both end as uncertain and are never taken again", async () => {
    const a = await owned("tn-crash"), b = await owned("tn-unknown");
    const { messages } = await queue(version(), [a.item, b.item]);
    const [crashed, unknown] = [await claim(messages[0].id), await claim(messages[1].id)];
    await adminQuery("update public.hone_studio_messages set lease_until=now()-interval '1 second' where id=$1", [crashed!.id]);
    expect(await finish(unknown!, "uncertain", null)).toBe("uncertain");
    for (const id of [crashed!.id, unknown!.id]) {
      expect(await claim(id)).toBeNull();
      expect(await state(id)).toBe("uncertain");
    }
    expect(await finish(crashed!, "sent")).toBeNull();
  });

  it("a refusal for now can be taken again by name", async () => {
    const a = await owned("tn-again"), { messages: [m] } = await queue(version(), [a.item]);
    expect(await finish((await claim(m.id))!, "retry", null)).toBe("pending");
    expect(await finish((await claim(m.id))!, "failed", null)).toBe("failed");
    expect(await claim(m.id)).toBeNull();
  });
});

describe("who", () => {
  it("refuses the whole list when one address is not an active member's confirmed one, or the studio is internal", async () => {
    const good = await owned("tn-good"), v = version();
    const member = await seedMember(good.s, "colleague");
    await verifyAuthUser(member.userId);
    const colleague = (await one("select email from auth.users where id=$1", [member.userId])).email as string;
    const internal = await accepted(details(), { terms: terms({ arrangement: "internal" }) });
    const unconfirmed = await seedStudio("tn-unconfirmed");
    await adminQuery("update auth.users set email_confirmed_at=null where id=$1", [unconfirmed.userId]);
    const raw = (await one("select email from auth.users where id=$1", [unconfirmed.userId])).email as string;
    const internalUser = (await one("select user_id from public.practitioners where studio_id=$1", [internal.studio])).user_id as string;
    for (const bad of [{ ...good.item, payload: mail("someone@example.test") },
      { ...good.item, user_id: member.userId }, { studio_id: internal.studio, user_id: internalUser, payload: mail(internal.owner) },
      { studio_id: unconfirmed.studioId, user_id: unconfirmed.userId, payload: mail(raw) }, { ...good.item, studio_id: randomUUID() }]) {
      expect(await queue(v, [good.item, bad])).toEqual({ status: "changed" });
    }
    expect(await count(v)).toBe(0);
    await adminQuery("update public.practitioners set active=false where id=$1", [good.s.practitionerId]);
    expect(await queue(v, [good.item])).toEqual({ status: "changed" });
    const team = { studio_id: good.s.studioId, user_id: member.userId, payload: mail(colleague) };
    await adminQuery("update public.practitioners set active=false where user_id=$1", [member.userId]);
    expect(await queue(v, [team])).toEqual({ status: "changed" });
  });

  it.each(["practitioner", "receptionist"])("a %s gets it like the owner, once, and may be left out", async (role) => {
    const a = await owned("tn-team-" + role), member = await seedMember(a.s, "team-" + role), v = version();
    await verifyAuthUser(member.userId);
    if (role === "receptionist") {
      await adminQuery("delete from public.practitioners where user_id=$1", [member.userId]);
      await adminQuery("insert into public.studio_receptionists(studio_id,user_id,display_name,active,terms_accepted_at,terms_version,privacy_accepted_at,privacy_version) values ($1,$2,'Desk',true,'2026-03-02T17:00:00Z','2026-01-01','2026-03-02T17:00:00Z','2026-01-01')", [a.s.studioId, member.userId]);
      expect((await facts(a.s.studioId)).people.find((p) => p.user_id === member.userId)?.accepted_on).toBe("2026-03-02");
    }
    const email = (await one("select email from auth.users where id=$1", [member.userId])).email as string;
    expect((await facts(a.s.studioId)).people.map((p) => [p.user_id, p.role])).toEqual(expect.arrayContaining([[a.s.userId, "owner"], [member.userId, role]]));
    const item = { studio_id: a.s.studioId, user_id: member.userId, payload: mail(email) };
    expect((await queue(v, [a.item, item])).messages).toHaveLength(2);
    await queue(v, [item]);
    expect(await count(v)).toBe(2);
    expect(await choose([member.userId], true)).toBe("saved");
    expect(await queue(version(), [item])).toEqual({ status: "changed" });
    expect(await choose([member.userId], false)).toBe("saved");
    await adminQuery(role === "receptionist" ? "update public.studio_receptionists set active=false, deactivated_at=now() where user_id=$1" : "update public.practitioners set active=false where user_id=$1", [member.userId]);
    expect(await queue(version(), [item])).toEqual({ status: "changed" });
  });

  it("refuses a login that was blocked in between", async () => {
    const a = await owned("tn-blocked"), v = version();
    await adminQuery("update auth.users set banned_until=now()+interval '1 day' where id=$1", [a.s.userId]);
    expect(await queue(v, [a.item])).toEqual({ status: "changed" });
    await adminQuery("update auth.users set banned_until=now()-interval '1 day' where id=$1", [a.s.userId]);
    expect((await queue(v, [a.item])).status).toBe("queued");
  });

  it("refuses an owner who accepted on or after the publish day in Toronto, unless included by choice or an earlier studio shows an older acceptance", async () => {
    const a = await owned("tn-late");
    const accept = (at: string) => adminQuery("update public.practitioners set terms_accepted_at=$2, terms_version='x', privacy_accepted_at=$2, privacy_version='x' where id=$1", [a.s.practitionerId, at]);
    await accept("2100-06-02T04:00:00Z");
    expect((await facts(a.s.studioId)).people[0].accepted_on).toBe("2100-06-02");
    expect(await queue("2100-06-02", [a.item])).toEqual({ status: "changed" });
    await choose([a.s.userId], true);
    expect(await queue("2100-06-02", [a.item])).toEqual({ status: "changed" });
    await choose([a.s.userId], false);
    expect((await queue("2100-06-02", [a.item])).status).toBe("queued");
    await adminQuery("delete from public.hone_terms_notice_choices where user_id=$1", [a.s.userId]);
    expect(await queue("2100-06-02", [a.item])).toEqual({ status: "changed" });
    await accept("2100-06-02T03:59:59Z");
    expect((await facts(a.s.studioId)).people[0].accepted_on).toBe("2100-06-01");
    expect((await queue("2100-06-02", [a.item])).status).toBe("queued");
    await accept("2100-07-01T12:00:00Z");
    const older = await seedStudio("tn-older");
    await adminQuery("insert into public.practitioners(studio_id,user_id,display_name,email,role,active,created_at) values ($1,$2,'Older','older@example.test','owner',false,'2100-01-01T12:00:00Z')", [older.studioId, a.s.userId]);
    expect((await facts(a.s.studioId)).people[0].accepted_on).toBe("2100-01-01");
  });

  it("an owner who was left out stays out for every version and every login of the mailbox, until it is taken back", async () => {
    const a = await owned("tn-left"), b = await owned("tn-stays");
    expect((await facts(a.s.studioId)).people[0].left_out).toBeNull();
    expect(await choose([a.s.userId], true)).toBe("saved");
    expect((await facts(a.s.studioId)).people[0].left_out).toBe(true);
    for (const v of [version(), version()]) {
      expect(await queue(v, [b.item, a.item])).toEqual({ status: "changed" });
      expect(await count(v)).toBe(0);
    }
    const twin = await owned("tn-twin"), box = "twin-" + a.s.studioId.slice(0, 8);
    await moveTo(a.s.userId, box + "@harness.local");
    await moveTo(twin.s.userId, box + "+2@harness.local");
    const other = { ...twin.item, payload: mail(box + "+2@harness.local") };
    expect(await queue(version(), [other])).toEqual({ status: "changed" });
    await adminQuery("update public.practitioners set role='practitioner' where id=$1", [a.s.practitionerId]);
    expect((await queue(version(), [other])).status, "a team member's choice counts for the mailbox like an owner's").toBe("changed");
    await adminQuery("update public.practitioners set role='owner' where id=$1", [a.s.practitionerId]);
    await adminQuery("update auth.users set banned_until=now()+interval '1 day' where id=$1", [a.s.userId]);
    expect(await queue(version(), [other])).toEqual({ status: "changed" });
    expect((await facts(a.s.studioId)).people[0]).toMatchObject({ blocked: true, left_out: true });
    expect(await choose([a.s.userId, twin.s.userId], false)).toBe("saved");
    expect((await facts(a.s.studioId)).people[0].left_out).toBe(false);
    expect((await queue(version(), [other])).status).toBe("queued");
    expect((await one("select count(*)::int as n from public.admin_action_events where action='terms_notice_choice' and target_id=$1", [a.s.userId])).n).toBe(2);
    expect(await choose([randomUUID()], true)).toBe("changed");
    await expect(choose([], true)).rejects.toThrow();
  });

  it("refuses no operator, no list and no version", async () => {
    const a = await owned("tn-input");
    await expect(adminQuery("select public.queue_terms_notices($1,$2,null,$3)", [version(), JSON.stringify([a.item]), OPERATOR.email])).rejects.toThrow();
    await expect(queue(version(), [])).rejects.toThrow();
    await expect(queue("soon", [a.item])).rejects.toThrow();
  });

  it("reads the facts of each studio: agreement, invitation, owners and their logins", async () => {
    const a = await owned("tn-facts");
    expect(await facts(a.s.studioId)).toMatchObject({ arrangement: null, invited: false, people: [{ user_id: a.s.userId, role: "owner", email: a.to, active: true, confirmed: true, blocked: false }] });
    await adminQuery("update auth.users set banned_until=now()+interval '1 day' where id=$1", [a.s.userId]);
    await adminQuery("update public.practitioners set active=false where id=$1", [a.s.practitionerId]);
    expect((await facts(a.s.studioId)).people).toMatchObject([{ active: false, blocked: true }]);
    const internal = await accepted(details(), { terms: terms({ arrangement: "internal" }) });
    expect(await facts(internal.studio)).toMatchObject({ arrangement: "internal", invited: false, people: [{ email: internal.owner, first_name: "Test" }] });
    expect(await facts((await created(details())).studio)).toMatchObject({ arrangement: null, invited: true, people: [] });
  });
});

describe("what the provider says later", () => {
  it("notes a delivery and a bounce for the right email only, and a bounce is final", async () => {
    const a = await owned("tn-later"), { messages: [m] } = await queue(version(), [a.item]);
    const note = async (id: string, provider: string, s: string) => (await one("select public.record_terms_notice_delivery($1,$2,$3,'bounced') as r", [id, provider, s])).r;
    expect(await note(m.id, "re_test", "bounced")).toBe(false);
    await finish((await claim(m.id))!, "sent", "re_later");
    expect(await note(m.id, "re_other", "bounced")).toBe(false);
    expect(await note(m.id, "re_later", "delivered")).toBe(true);
    expect(await note(m.id, "re_later", "bounced")).toBe(true);
    expect(await note(m.id, "re_later", "delivered")).toBe(false);
    expect(await state(m.id)).toBe("bounced");
    await expect(note(m.id, "re_later", "pending")).rejects.toThrow();
    const invitation = (await created(details())).message!;
    await finish((await claim(invitation))!, "sent", "re_invitation");
    expect(await note(invitation, "re_invitation", "bounced")).toBe(false);
  });
});

describe("who may call it", () => {
  it.each(["anon", "authenticated"] as const)("%s may call none of it", async (role) => {
    for (const call of ["terms_notice_studios()", "choose_terms_notice(array[gen_random_uuid()],true,gen_random_uuid(),'a@b.test')", "terms_notice_mailbox('a@b.test')", "terms_notice_accepted_on(gen_random_uuid())", "queue_terms_notices('1910-01-01','[]',gen_random_uuid(),'a@b.test')", "record_terms_notice_delivery(gen_random_uuid(),'x','delivered',null)", "claim_studio_message(null)"]) {
      await expect(asRole(role, async (q) => q("select public." + call)), call).rejects.toThrow(/permission denied/);
    }
    await expect(asRole(role, async (q) => q("select * from public.hone_terms_notice_choices"))).rejects.toThrow(/permission denied/);
  });
});
