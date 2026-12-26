import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, asUser, closePool, seedMember, seedStudio, type SeededStudio } from "./helpers/harness";

// 0598 on the real database. Every record below is made up; no Stripe account is read.
afterAll(closePool);

const RECORD = "select * from public.record_practice_stripe_records($1,$2,$3,$4::jsonb,$5,$6,$7)";
const account = (s: SeededStudio) => `acct_${s.studioId.replace(/-/g, "")}`;
const txn = (over: Record<string, unknown> = {}) => ({
  id: `txn_${randomUUID().replace(/-/g, "")}`, type: "charge", category: "charge", source_id: "ch_1", payment_intent_id: "pi_1", charge_id: "ch_1",
  stripe_created_at: "2026-12-02T15:00:00Z", available_on: "2026-12-04T00:00:00Z", currency: "cad", exchange_rate: null,
  amount_cents: 10000, fee_cents: 360, net_cents: 9640, stripe_fee_cents: 320, fee_tax_cents: 40, application_fee_cents: 0, other_fee_cents: 0, ...over,
});
async function studio(label: string, country = true) {
  const s = await seedStudio(label);
  await adminQuery("insert into public.studio_payment_settings(studio_id,stripe_account_id,stripe_livemode) values ($1,$2,true)", [s.studioId, account(s)]);
  const known = (await adminQuery("select 1 from public.studio_payment_jurisdictions where studio_id=$1", [s.studioId])).rowCount;
  if (country && !known) throw new Error("harness studio has no country");
  if (!country) await adminQuery("delete from public.studio_payment_jurisdictions where studio_id=$1", [s.studioId]);
  return s;
}
const record = async (s: SeededStudio, rows: unknown, over: { account?: string; live?: boolean; from?: string | null; through?: string | null; failure?: string | null } = {}) =>
  (await adminTx(async (q) => { await q("set local role service_role"); return q(RECORD, [s.studioId, over.account ?? account(s), over.live ?? true, JSON.stringify(rows),
    over.from === undefined ? "2026-12-01T00:00:00Z" : over.from, over.through === undefined ? "2026-12-03T00:00:00Z" : over.through, over.failure ?? null]); })).rows[0];

it("stores each Stripe record once, and never overwrites one", async () => {
  const s = await studio("fees-once");
  const one = txn();
  expect(await record(s, [one])).toEqual({ out_result: "ok", out_added: 1, out_changed: 0 });
  expect(await record(s, [one])).toEqual({ out_result: "ok", out_added: 0, out_changed: 0 });
  const other = { ...one, fee_cents: 400, net_cents: 9600, stripe_fee_cents: 360 };
  expect(await record(s, [other])).toEqual({ out_result: "ok", out_added: 0, out_changed: 1 });
  expect((await adminQuery("select fee_cents::int fee from public.practice_stripe_records where studio_id=$1", [s.studioId])).rows).toEqual([{ fee: 360 }]);
  await expect(adminQuery("update public.practice_stripe_records set fee_cents=1 where studio_id=$1", [s.studioId])).rejects.toMatchObject({ code: "23514" });
});

it("refuses a record whose parts don't add up, another studio's account, the wrong mode and a studio without a country", async () => {
  const a = await studio("fees-a");
  const b = await studio("fees-b");
  await expect(record(a, [txn({ stripe_fee_cents: 319 })])).rejects.toMatchObject({ code: "23514" });
  await expect(record(a, [txn({ net_cents: 9641 })])).rejects.toMatchObject({ code: "23514" });
  expect((await record(a, [txn()], { account: account(b) })).out_result).toBe("not_this_studio");
  expect((await record(a, [txn()], { live: false })).out_result).toBe("not_this_studio");
  expect((await record(a, {})).out_result).toBe("invalid_input");
  expect((await record(a, [], { through: null })).out_result).toBe("invalid_input");
  expect((await record(await studio("fees-none", false), [txn()])).out_result).toBe("no_country");
  expect((await adminQuery("select count(*)::int n from public.practice_stripe_records where studio_id=any($1)", [[a.studioId, b.studioId]])).rows).toEqual([{ n: 0 }]);
});

it("keeps how far Stripe was read, and what was read before a failure", async () => {
  const s = await studio("fees-range");
  await record(s, []);
  await record(s, [], { from: "2026-11-01T00:00:00Z", through: "2026-12-02T00:00:00Z" });
  await record(s, [], { from: null, through: null, failure: "stripe_unavailable" });
  const row = (await adminQuery("select read_from, read_through, checked_at, failure, failed_at from public.practice_stripe_reads where studio_id=$1", [s.studioId])).rows[0];
  expect([row.read_from.toISOString(), row.read_through.toISOString(), row.failure]).toEqual(["2026-11-01T00:00:00.000Z", "2026-12-03T00:00:00.000Z", "stripe_unavailable"]);
  expect(row.checked_at).not.toBeNull();
  await record(s, []);
  expect((await adminQuery("select failure, failed_at from public.practice_stripe_reads where studio_id=$1", [s.studioId])).rows).toEqual([{ failure: null, failed_at: null }]);
});

it("shows the records to that studio's owner only, and lets nobody write them", async () => {
  const s = await studio("fees-read");
  const other = await studio("fees-other");
  const colleague = await seedMember(s, "staff");
  await record(s, [txn()]);
  const count = (user: string) => asUser(user, async (q) => [
    (await q("select id from public.practice_stripe_records where studio_id=$1", [s.studioId])).rowCount,
    (await q("select studio_id from public.practice_stripe_reads where studio_id=$1", [s.studioId])).rowCount,
  ]);
  expect(await count(s.userId)).toEqual([1, 1]);
  for (const user of [colleague.userId, other.userId]) expect(await count(user)).toEqual([0, 0]);
  await expect(asRole("anon", (q) => q("select id from public.practice_stripe_records"))).rejects.toMatchObject({ code: "42501" });
  for (const sql of ["delete from public.practice_stripe_records", "update public.practice_stripe_reads set failure=null", "insert into public.practice_stripe_reads(studio_id,stripe_account_id,livemode) select gen_random_uuid(),'acct_x',true"]) {
    await expect(asUser(s.userId, (q) => q(sql))).rejects.toMatchObject({ code: "42501" });
  }
  await expect(asUser(s.userId, (q) => q(RECORD, [s.studioId, account(s), true, "[]", null, null, null]))).rejects.toMatchObject({ code: "42501" });
});

it("lets only the owner choose, change and stop the start date, and keeps who did it", async () => {
  const s = await studio("fees-start");
  const other = await studio("fees-start-other");
  const colleague = await seedMember(s, "staff");
  const set = (user: string, from: string | null) => asUser(user, (q) => q("select public.set_practice_stripe_fees_from($1,$2,'CAD')", [s.studioId, from]));
  for (const user of [colleague.userId, other.userId]) await expect(set(user, "2026-12-01")).rejects.toMatchObject({ code: "42501" });
  await expect(set(s.userId, "2099-01-01")).rejects.toMatchObject({ code: "22023" });
  for (const day of ["2025-12-02", "2025-12-31"]) await expect(set(s.userId, day)).rejects.toMatchObject({ code: "22023" });
  await set(s.userId, "2025-12-01");
  await expect(adminQuery("update public.practice_finance_settings set stripe_fees_from='2025-12-05' where studio_id=$1", [s.studioId])).rejects.toMatchObject({ code: "23514" });
  await set(s.userId, "2025-12-01");
  const turn = await adminTx(async (q) => { await q("set local role service_role"); return q("update public.practice_finance_settings set stripe_fees_tried_at=now() where studio_id=$1 returning stripe_fees_from::text f", [s.studioId]); });
  expect(turn.rows).toEqual([{ f: "2025-12-01" }]);
  await set(s.userId, "2025-11-01");
  await set(s.userId, null);
  const rows = (await asUser(s.userId, (q) => q("select actor_id, action, detail from public.practice_finance_audit where studio_id=$1 and entity='stripe_fees' order by id", [s.studioId]))).rows;
  expect(rows.map((r) => r.detail)).toEqual([{ before: null, after: "2025-12-01" }, { before: "2025-12-01", after: "2025-11-01" }, { before: "2025-11-01", after: null }]);
  expect(new Set(rows.map((r) => r.actor_id))).toEqual(new Set([s.practitionerId]));
});

it("keeps the owner's answer on a cost recorded by hand without changing the cost", async () => {
  const s = await studio("fees-overlap");
  const id = (await asUser(s.userId, (q) => q(
    "insert into public.practice_expenses(studio_id,created_by,client_request_id,incurred_on,category_key,total_cents,currency,payment_method) values ($1,$2,gen_random_uuid(),current_date,'processing_fees',5225,'CAD','card') returning id",
    [s.studioId, s.practitionerId]))).rows[0].id;
  const answer = (value: string | null) => asUser(s.userId, (q) => q("update public.practice_expenses set stripe_fee_overlap=$2 where id=$1 returning total_cents::int cents, stripe_fee_overlap, voided_at", [id, value]));
  expect((await answer("same")).rows).toEqual([{ cents: 5225, stripe_fee_overlap: "same", voided_at: null }]);
  expect((await answer("separate")).rows[0].stripe_fee_overlap).toBe("separate");
  await expect(answer("maybe")).rejects.toMatchObject({ code: "23514" });
});
