import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asRole, asUser, closePool, seedMember } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";
import { splitMoneyFound } from "@/lib/billing/visit-payments-core";

// The outcome-repair refusal reads split money through lib/billing/visit-payments.ts `visitHasSplitMoney`. It runs the SAME reads as below, on the SAME
// grants the migrated chain gives (0393: the ledger tables are SELECT-able by `authenticated` through an owner-only policy, and by no other role, service_role
// included), and decides with the SAME pure function. A source test can pin spelling; only this can show what the database lets each caller see.
// Synthetic values only.

type Q = (t: string, p?: unknown[]) => Promise<{ rows: any[] }>;
const created: string[] = [];
async function visit(): Promise<PaymentScenario> {
  const s = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: false, attempt: "none", bookedService: { name: "Synthetic service", priceCents: 22500 } });
  created.push(s.studioId);
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'`);
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing`, [s.studioId]);
  return s;
}
afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'split_payments' and studio_id = any($1::uuid[])`, [created]).catch(() => undefined);
  await closePool();
});

const ensure = (s: PaymentScenario) => asUser(s.practitionerUserId, (q) => q(`select * from public.ensure_visit_bill($1,$2,null,null,false)`, [s.studioId, s.appointmentId])).then((r) => r.rows[0]);
const cash = (s: PaymentScenario, cents: number) =>
  asUser(s.practitionerUserId, (q) => q(`select * from public.record_visit_external_payment($1,$2,'paid_cash',$3,$4,null)`, [s.studioId, s.appointmentId, cents, randomUUID()])).then((r) => r.rows[0]);

type Res = { error?: unknown; data?: unknown };
/** Run one read the way supabase-js would report it: { data } on success, { error } when the database refuses. */
async function read(q: Q, text: string, params: unknown[]): Promise<Res> {
  try {
    return { data: (await q(text, params)).rows };
  } catch (error) {
    return { error };
  }
}
/** The helper's four reads for one caller, exactly as visitHasSplitMoney issues them. `session` is the signed-in client; the card attempts use the service role. */
async function helperAnswer(s: PaymentScenario, session: (fn: (q: Q) => Promise<Res[]>) => Promise<Res[]>): Promise<{ refuse: boolean; parts: Res[] }> {
  const [owner, bill, external] = await session(async (q) => [
    await read(q, `select public.is_studio_owner($1) as v`, [s.studioId]).then((r) => (r.error ? r : { data: (r.data as { v: boolean }[])[0].v })),
    await read(q, `select id from public.visit_bills where studio_id=$1 and appointment_id=$2 and superseded_at is null limit 1`, [s.studioId, s.appointmentId]),
    await read(q, `select id from public.visit_external_payments where studio_id=$1 and appointment_id=$2 limit 1`, [s.studioId, s.appointmentId]),
  ]);
  const card = await asRole("service_role", async (q) =>
    read(q, `select id from public.payment_charge_attempts where studio_id=$1 and appointment_id=$2 and visit_bill_id is not null limit 1`, [s.studioId, s.appointmentId]),
  );
  return { refuse: splitMoneyFound({ owner, bill, external, card }), parts: [owner, bill, external, card] };
}
const asOwnerSession = (s: PaymentScenario) => (fn: (q: Q) => Promise<Res[]>) => asUser(s.practitionerUserId, fn);

describe("the grants the helper depends on (0393), proved on the migrated chain", () => {
  it("service_role CANNOT read the ledger tables: reading them with it would error for every visit and refuse every repair", async () => {
    for (const t of ["visit_bills", "visit_external_payments"]) {
      const r = await asRole("service_role", (q) => read(q, `select id from public.${t} limit 1`, []));
      expect(r.error, `${t}: service_role must be refused`).toBeTruthy();
    }
    const card = await asRole("service_role", (q) => read(q, `select id from public.payment_charge_attempts limit 1`, []));
    expect(card.error, "the card attempts ARE readable by the service role").toBeUndefined();
  });

  it("anon cannot read them either", async () => {
    for (const t of ["visit_bills", "visit_external_payments"]) {
      expect((await asRole("anon", (q) => read(q, `select id from public.${t} limit 1`, []))).error).toBeTruthy();
    }
  });
});

describe("the answer the helper gets under the real grants", () => {
  it("NO MONEY: the owner's reads all succeed and are empty, so the answer is false (repair allowed)", async () => {
    const s = await visit();
    const a = await helperAnswer(s, asOwnerSession(s));
    expect(a.parts.every((p) => !p.error)).toBe(true);
    expect(a.parts[0].data).toBe(true);
    expect(a.refuse).toBe(false);
  });

  it("A LIVE BILL (nothing paid yet): true", async () => {
    const s = await visit();
    await ensure(s);
    expect((await helperAnswer(s, asOwnerSession(s))).refuse).toBe(true);
  });

  it("CASH on the bill: true", async () => {
    const s = await visit();
    await ensure(s);
    expect((await cash(s, 5000)).result).toBe("recorded");
    expect((await helperAnswer(s, asOwnerSession(s))).refuse).toBe(true);
  });

  it("A SUPERSEDED bill alone (no live bill, no payment, no attempt): false", async () => {
    const s = await visit();
    const bill = await ensure(s);
    const other = await visit();
    const otherBill = await ensure(other);
    // The state under test: the visit's only bill is retired (superseded_at set, pointing at some other bill row) and no live bill remains. The table's own
    // guard forbids building this by hand, so it is disabled for ONE statement; the READ under test is what is being judged, not the writer.
    await adminQuery(`alter table public.visit_bills disable trigger visit_bills_guard_trg`);
    try {
      await adminQuery(`update public.visit_bills set superseded_at = now(), superseded_by_id = $2 where id = $1`, [bill.bill_id, otherBill.bill_id]);
    } finally {
      await adminQuery(`alter table public.visit_bills enable trigger visit_bills_guard_trg`);
    }
    const live = await adminQuery(`select count(*)::int n from public.visit_bills where appointment_id=$1 and superseded_at is null`, [s.appointmentId]);
    expect(live.rows[0].n, "setup: no live bill remains").toBe(0);
    const a = await helperAnswer(s, asOwnerSession(s));
    expect(a.parts.every((p) => !p.error)).toBe(true);
    expect(a.refuse).toBe(false);
  });

  it("AN ERRORING READ: true (here the visit-ledger read is refused by running it as service_role, which the grants deny)", async () => {
    const s = await visit();
    const [owner, bill] = await asUser(s.practitionerUserId, async (q) => [
      await read(q, `select public.is_studio_owner($1) as v`, [s.studioId]).then((r) => ({ data: (r.data as { v: boolean }[])[0].v })),
      await read(q, `select id from public.visit_bills where studio_id=$1 and appointment_id=$2 and superseded_at is null limit 1`, [s.studioId, s.appointmentId]),
    ]);
    const external = await asRole("service_role", (q) => read(q, `select id from public.visit_external_payments where studio_id=$1 and appointment_id=$2 limit 1`, [s.studioId, s.appointmentId]));
    expect(external.error).toBeTruthy();
    expect(splitMoneyFound({ owner, bill, external, card: { data: [] } })).toBe(true);
  });

  it("A NON-OWNER cannot produce false-means-allowed: a colleague and a stranger read zero rows from a visit that HAS money, but is_studio_owner is false, so the answer is true", async () => {
    const s = await visit();
    await ensure(s);
    await cash(s, 5000);
    const mate = await seedMember({ studioId: s.studioId } as never, "colleague");
    const other = await visit();
    for (const who of [mate.userId, other.practitionerUserId]) {
      const a = await helperAnswer(s, (fn) => asUser(who, fn));
      expect(a.parts[1].data, "RLS hides the bill from a non-owner (an empty read)").toEqual([]);
      expect(a.parts[2].data).toEqual([]);
      expect(a.parts[0].data, "ownership is false").toBe(false);
      expect(a.refuse, "so the answer is REFUSE, never allowed").toBe(true);
    }
  });
});
