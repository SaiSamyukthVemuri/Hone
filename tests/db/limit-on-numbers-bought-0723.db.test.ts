import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { inRolledBackTx } from "./helpers/deploy-first";

const UP = readFileSync("supabase/migrations/0723_limit_on_numbers_bought.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0723_limit_on_numbers_bought.down.sql", "utf8");
const inner = (sql: string) => sql.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
const hex = () => randomBytes(16).toString("hex");
const run: UserQuery = (sql, params) => adminQuery(sql, params) as never;

type Answer = { answer: string; bought_today: number | null; held_now: number | null };
type Claim = { key: string; gen: number };
const SIZE = 8;
const studios: SeededStudio[] = [];
beforeAll(async () => {
  for (let i = 0; i < SIZE; i++) {
    const s = await seedStudio(`numbers-${i}`, { verifiedPaymentJurisdiction: false });
    await adminQuery("select * from public.set_studio_payment_jurisdiction($1,'US','usd','fixture:db-harness','Synthetic verified onboarding pair',false,$2)", [s.studioId, `fixture:${s.studioId}`]);
    await adminQuery("insert into public.studio_twilio_accounts (studio_id, account_sid, state) values ($1, $2, 'active')", [s.studioId, `AC${hex()}`]);
    studios.push(s);
  }
});
afterAll(closePool);

const number = () => `+1844${String(2_000_000 + Math.floor(Math.random() * 7_999_999))}`;
async function claim(s: SeededStudio, q: UserQuery = run, phone = number()): Promise<Claim> {
  const row = (await q("select result, claim_key as key, lease_generation as gen from public.claim_studio_sms_provisioning($1, $2, 'US', null, $3)", [s.studioId, s.userId, phone])).rows[0] as Claim & { result: string };
  expect(row.result).toBe("claimed");
  return { key: row.key, gen: row.gen };
}
const allow = async (s: SeededStudio, c: Claim, q: UserQuery = run, needsNoPlan = true) =>
  (await q("select * from public.allow_studio_number_purchase($1, $2, $3, $4)", [s.studioId, c.key, c.gen, needsNoPlan])).rows[0] as Answer;
const limits = (q: UserQuery, day: number, held: number) => q("update public.texting_limit_settings set numbers_per_day = $1, numbers_held = $2", [day, held]);
/** Other test files buy nothing in this database, so the limits start from zero in each rolled-back walk. */
const fresh = (q: UserQuery) => q("delete from public.studio_number_purchases", []);
const giveBack = async (s: SeededStudio, c: Claim, q: UserQuery) => {
  const failed = await q("select public.fail_studio_sms_provisioning($1, $2, $3, 'number_no_longer_available') as r", [s.studioId, c.key, c.gen]);
  expect(failed.rows).toEqual([{ r: "failed" }]);
  const id = (await q("select id from public.studio_sms_senders where provisioning_claim_key = $1", [c.key])).rows[0]!.id;
  expect((await q("select public.release_unpurchased_studio_sms_claim($1, $2, $3, $4, $5) as r", [s.studioId, s.userId, id, c.key, c.gen])).rows).toEqual([{ r: "released" }]);
};

describe("0723: how many numbers Hone buys", () => {
  it("starts at 5 in 24 hours and 25 held, and an operator changes it at once", () => inRolledBackTx(async (q) => {
    expect((await q("select numbers_per_day, numbers_held from public.texting_limit_settings", [])).rows).toEqual([{ numbers_per_day: 5, numbers_held: 25 }]);
    await fresh(q);
    for (let i = 0; i < 5; i++) expect(await allow(studios[i]!, await claim(studios[i]!, q), q)).toEqual({ answer: "allowed", bought_today: i + 1, held_now: i + 1 });
    const sixth = await claim(studios[5]!, q);
    expect(await allow(studios[5]!, sixth, q)).toEqual({ answer: "day_limit", bought_today: 5, held_now: 5 });
    await limits(q, 6, 25);
    expect((await allow(studios[5]!, sixth, q)).answer).toBe("allowed");
  }));
  it("a refused studio loses nothing: it keeps its claim and the chosen number, and gets it the next day", () => inRolledBackTx(async (q) => {
    await fresh(q);
    await limits(q, 1, 25);
    await allow(studios[0]!, await claim(studios[0]!, q), q);
    const chosen = number();
    const refused = await claim(studios[1]!, q, chosen);
    expect((await allow(studios[1]!, refused, q)).answer).toBe("day_limit");
    expect((await q("select public.fail_studio_sms_provisioning($1, $2, $3, 'purchase_refused') as r", [studios[1]!.studioId, refused.key, refused.gen])).rows).toEqual([{ r: "failed" }]);
    await q("update public.studio_number_purchases set allowed_at = allowed_at - interval '25 hours'", []);
    const again = await claim(studios[1]!, q, chosen);
    expect(again.key).toBe(refused.key);
    expect(await allow(studios[1]!, again, q)).toEqual({ answer: "allowed", bought_today: 1, held_now: 2 });
  }));
  it("the total stops the purchase also on a day with room, and 0 stops every one", () => inRolledBackTx(async (q) => {
    await fresh(q);
    await limits(q, 5, 1);
    await allow(studios[0]!, await claim(studios[0]!, q), q);
    await q("update public.studio_number_purchases set allowed_at = allowed_at - interval '25 hours'", []);
    const second = await claim(studios[1]!, q);
    expect(await allow(studios[1]!, second, q)).toEqual({ answer: "held_limit", bought_today: 0, held_now: 1 });
    await limits(q, 0, 25);
    expect((await allow(studios[1]!, second, q)).answer).toBe("day_limit");
  }));
  it("the same claim is one number, however often it is tried again", () => inRolledBackTx(async (q) => {
    await fresh(q);
    await limits(q, 1, 1);
    const c = await claim(studios[0]!, q);
    for (let i = 0; i < 3; i++) expect(await allow(studios[0]!, c, q)).toEqual({ answer: "allowed", bought_today: 1, held_now: 1 });
  }));
  it("a number somebody else took does not count, a number that was given back leaves the total only", () => inRolledBackTx(async (q) => {
    await fresh(q);
    const lost = await claim(studios[0]!, q);
    await allow(studios[0]!, lost, q);
    await giveBack(studios[0]!, lost, q);
    const kept = await claim(studios[0]!, q);
    expect(await allow(studios[0]!, kept, q)).toEqual({ answer: "allowed", bought_today: 1, held_now: 1 });
    await q("update public.studio_sms_senders set phone_number_sid = $2, phone_number = claimed_phone_number where provisioning_claim_key = $1", [kept.key, `PN${hex()}`]);
    await q("set local session_replication_role = replica", []);
    await q("update public.studio_sms_senders set status = 'released', released_at = now() where provisioning_claim_key = $1", [kept.key]);
    await q("set local session_replication_role = origin", []);
    expect(await allow(studios[1]!, await claim(studios[1]!, q), q)).toEqual({ answer: "allowed", bought_today: 2, held_now: 1 });
  }));
  it("a closed studio's number still counts, because it still costs money", () => inRolledBackTx(async (q) => {
    await fresh(q);
    const c = await claim(studios[0]!, q);
    await allow(studios[0]!, c, q);
    await q("set local session_replication_role = replica", []);
    await q("delete from public.studio_sms_senders where provisioning_claim_key = $1", [c.key]);
    await q("update public.studio_number_purchases set studio_id = null", []);
    await q("set local session_replication_role = origin", []);
    expect(await allow(studios[1]!, await claim(studios[1]!, q), q)).toEqual({ answer: "allowed", bought_today: 2, held_now: 2 });
  }));
  it("only the worker that holds the claim gets an answer that buys", () => inRolledBackTx(async (q) => {
    await fresh(q);
    const c = await claim(studios[0]!, q);
    const none = { answer: "lease_lost", bought_today: null, held_now: null };
    expect(await allow(studios[0]!, { ...c, gen: c.gen + 1 }, q)).toEqual(none);
    expect(await allow(studios[1]!, c, q), "another studio").toEqual(none);
    expect((await q("select count(*)::int as n from public.studio_number_purchases", [])).rows).toEqual([{ n: 0 }]);
  }));
  it("purchases at the same moment never pass a limit together", async () => {
    const was = (await adminQuery("select numbers_per_day as day, numbers_held as held from public.texting_limit_settings")).rows[0] as { day: number; held: number };
    const before = Number((await adminQuery("select count(*) as n from public.studio_number_purchases where allowed_at > now() - interval '24 hours'")).rows[0]!.n);
    const claims = await Promise.all(studios.map((s) => claim(s)));
    try {
      await limits(run, before + 3, 1000);
      const answers = await Promise.all(studios.map((s, i) => allow(s, claims[i]!)));
      expect(answers.map((a) => a.answer).sort()).toEqual([...Array(3).fill("allowed"), ...Array(SIZE - 3).fill("day_limit")]);
    } finally {
      await limits(run, was.day, was.held);
      await adminQuery("delete from public.studio_number_purchases where claim_key = any($1::text[])", [claims.map((c) => c.key)]);
      await adminQuery("delete from public.studio_sms_senders where provisioning_claim_key = any($1::text[])", [claims.map((c) => c.key)]);
    }
  });
});

describe("0723: a plan that runs now, asked in the same step", () => {
  const paid = async (s: SeededStudio, q: UserQuery) => {
    const id = randomUUID();
    await q(
      `insert into public.hone_signup_attempts (id, user_id, plan, studio_name, owner_name, owner_email, state, customer_id, subscription_id, studio_id, payment_country)
       values ($1, $2, 'studio', 'Numbers studio', 'Numbers owner', 'numbers-owner@example.com', 'paid', $3, $4, $5, 'US')`,
      [id, s.userId, `cus_${id.slice(0, 8)}`, `sub_${id.slice(0, 8)}`, s.studioId],
    );
    return id;
  };
  const invoice = (q: UserQuery, attempt: string, set: string) =>
    q(`insert into public.hone_renewal_invoices (invoice_id, attempt_id) values ($1, $2)`, [`in_${attempt.slice(0, 8)}`, attempt]).then(() => q(`update public.hone_renewal_invoices set ${set} where attempt_id = $1`, [attempt]));
  type Case = [string, string, ((q: UserQuery, attempt: string) => Promise<unknown>) | null];
  const attempts = (set: string) => (q: UserQuery, id: string) => q(`update public.hone_signup_attempts set ${set} where id = $1`, [id]);
  it.each<Case>([
    ["a paid plan", "allowed", async () => undefined],
    ["a paid plan that ends on a day still ahead", "allowed", attempts("cancel_at = now() + interval '3 days'")],
    ["a failed invoice that was paid later", "allowed", (q, id) => invoice(q, id, "failed_at = now() - interval '1 hour', paid = true")],
    ["a failed invoice that was voided", "allowed", (q, id) => invoice(q, id, "failed_at = now() - interval '1 hour', voided_at = now(), voided_event_id = 'evt_voided', voided_by_paid_invoice = 'in_replacement'")],
    ["no plan", "no_plan", null],
    ["a payment that failed an hour ago", "no_plan", (q, id) => invoice(q, id, "failed_at = now() - interval '1 hour'")],
    ["a planned end that has passed", "no_plan", attempts("cancel_at = now() - interval '1 minute'")],
    ["a cancelled plan", "no_plan", attempts("canceled_at = now()")],
  ])("%s: %s", (_name, answer, make) => inRolledBackTx(async (q) => {
    await fresh(q);
    const s = studios[0]!;
    await q("set local session_replication_role = replica", []);
    if (make) await make(q, await paid(s, q));
    await q("set local session_replication_role = origin", []);
    expect((await allow(s, await claim(s, q), q, false)).answer).toBe(answer);
    expect((await q("select count(*)::int as n from public.studio_number_purchases", [])).rows).toEqual([{ n: answer === "allowed" ? 1 : 0 }]);
  }));
  it("an unanswered question about the operator's list is a no", () => inRolledBackTx(async (q) => {
    const c = await claim(studios[0]!, q);
    expect((await allow(studios[0]!, c, q, null as never)).answer).toBe("no_plan");
  }));
});

describe("0723: who may use it, and the way back", () => {
  it.each(["anon", "authenticated"] as const)("%s can't ask", async (role) => {
    await expect(asRole(role, (q) => q("select * from public.allow_studio_number_purchase($1, 'x', 1, true)", [randomUUID()]))).rejects.toMatchObject({ code: "42501" });
  });
  it.each(["anon", "authenticated", "service_role"] as const)("%s reads and writes neither the record nor the limits", async (role) => {
    await expect(asRole(role, (q) => q("select * from public.studio_number_purchases"))).rejects.toMatchObject({ code: "42501" });
    await expect(asRole(role, (q) => q("update public.texting_limit_settings set numbers_per_day = 100"))).rejects.toMatchObject({ code: "42501" });
  });
  it("goes out and in again while nothing was bought, and is refused after a purchase", async () => {
    await inRolledBackTx(async (q) => {
      await fresh(q);
      await q(inner(DOWN), undefined as never);
      expect((await q("select to_regclass('public.studio_number_purchases') as t", [])).rows).toEqual([{ t: null }]);
      await q(inner(UP), undefined as never);
      expect((await allow(studios[0]!, await claim(studios[0]!, q), q)).answer).toBe("allowed");
      await expect(q(inner(DOWN), undefined as never)).rejects.toMatchObject({ code: "23514" });
    });
  });
});
