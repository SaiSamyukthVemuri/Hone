import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { adminQuery, asUser, closePool, resolveLocalDbUrl } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

type Row = Record<string, unknown> & { result?: string; refund_id?: string; status?: string; outstanding_cents?: number; refunded_cents?: number };
type Q = (t: string, p?: unknown[]) => Promise<{ rows: Row[] }>;
const created: string[] = [];
async function visit(): Promise<PaymentScenario> {
  const s = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt: "none", bookedService: { name: "Synthetic service", priceCents: 22500 } });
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
const owner = <T,>(s: PaymentScenario, fn: (q: Q) => Promise<T>) => asUser(s.practitionerUserId, fn as never) as Promise<T>;
const ensure = (s: PaymentScenario) => owner(s, (q) => q(`select * from public.ensure_visit_bill($1,$2,null,null,false)`, [s.studioId, s.appointmentId])).then((r) => r.rows[0]);
const pay = (s: PaymentScenario, method: string, cents: number) =>
  owner(s, (q) => q(`select * from public.record_visit_external_payment($1,$2,$3,$4,$5,null)`, [s.studioId, s.appointmentId, method, cents, randomUUID()])).then((r) => r.rows[0]);
const position = (s: PaymentScenario) => owner(s, (q) => q(`select * from public.get_visit_payment_position($1,$2)`, [s.studioId, s.appointmentId])).then((r) => r.rows[0]);
const outstanding = async (s: PaymentScenario) => Number((await position(s)).outstanding_cents);
let seq = 0;
const tok = () => `${Date.now().toString(36)}${(seq++).toString(36)}${randomUUID().slice(0, 6)}`;
const cardRow = (s: PaymentScenario, cents: number, status: "ready" | "succeeded" = "succeeded") =>
  adminQuery(
    `insert into public.payment_charge_attempts
       (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode, stripe_account_id,
        client_payment_method_id, card_authorization_signature_id, stripe_payment_intent_id, stripe_charge_id, charged_at, submission_id)
     select $1,'session_payment',$2,$3,$4,$5,$6,'cad',$7,true,'acct_synthetic_live',
        (select id from public.client_payment_methods where client_id=$2 and studio_id=$1 limit 1),
        (select id from public.client_consent_signatures where client_id=$2 and studio_id=$1 order by template_version desc limit 1),
        $8,$9,$10,$11 returning id`,
    [s.studioId, s.clientId, s.sessionId, s.appointmentId, s.practitionerId, cents, status,
     status === "succeeded" ? `pi_test_${tok()}` : null, status === "succeeded" ? `ch_test_${tok()}` : null, status === "succeeded" ? new Date().toISOString() : null, randomUUID()],
  ).then((r) => r.rows[0].id as string);
const refund = (s: PaymentScenario, target: { attempt?: string; external?: string }, cents: number, o: { kind?: string; reason?: string; submission?: string } = {}) =>
  owner(s, (q) => q(`select * from public.request_payment_refund($1,$2,$3,$4,$5,$6,$7,$8)`,
    [s.studioId, s.appointmentId, target.attempt ?? null, target.external ?? null, cents, o.kind ?? "payment_reversal", o.reason ?? "client asked for it back", o.submission ?? randomUUID()])).then((r) => r.rows[0]);
const finish = (refundId: string, outcome: "succeeded" | "failed") => outcome === "succeeded"
  ? adminQuery(`select * from public.finish_payment_refund($1,'succeeded',$2,'succeeded',null,null,null)`, [refundId, `re_test_${tok()}`]).then((r) => r.rows[0])
  : adminQuery(`select * from public.finish_payment_refund($1,'failed',null,null,'card_declined','x',null)`, [refundId]).then((r) => r.rows[0]);
const refundRow = (id: string) => adminQuery(`select * from public.payment_refunds where id = $1`, [id]).then((r) => r.rows[0]);

describe("0462 PRODUCT RULE (Sam, 12 Dec 2026): an owner-chosen payment reversal reopens the balance only once it SUCCEEDS", () => {
  it("a card reversal: pending reopens nothing, failed reopens nothing, succeeded reopens exactly its amount", async () => {
    const s = await visit();
    await ensure(s);
    const a = await cardRow(s, 22500);
    expect(await outstanding(s)).toBe(0);
    const failed = await refund(s, { attempt: a }, 5000);
    expect(failed.status).toBe("pending_stripe");
    expect(await outstanding(s)).toBe(0);
    await finish(failed.refund_id!, "failed");
    expect(await outstanding(s)).toBe(0);
    const ok = await refund(s, { attempt: a }, 5000);
    expect(await outstanding(s)).toBe(0);
    await finish(ok.refund_id!, "succeeded");
    expect(await position(s)).toMatchObject({ outstanding_cents: 5000, refunded_cents: 5000 });
  });
  it("a refund that succeeded can never move to failed, so a reopened balance cannot be left open by a later failure", async () => {
    const s = await visit();
    await ensure(s);
    const a = await cardRow(s, 22500);
    const r = await refund(s, { attempt: a }, 5000);
    await finish(r.refund_id!, "succeeded");
    await expect(adminQuery(`update public.payment_refunds set status = 'failed' where id = $1`, [r.refund_id])).rejects.toThrow(/a settled refund is final/);
    expect(await finish(r.refund_id!, "failed")).toMatchObject({ result: "already_settled" });
    expect(await outstanding(s)).toBe(5000);
  });
  it("a cash reversal is recorded as succeeded at once and reopens its amount", async () => {
    const s = await visit();
    await ensure(s);
    const cash = await pay(s, "paid_cash", 22500);
    const r = await refund(s, { external: cash.payment_id as string }, 4000);
    expect(r).toMatchObject({ result: "requested", status: "succeeded" });
    expect(await outstanding(s)).toBe(4000);
  });
});

describe("0462 no double charge: the reopened amount can be collected once and no more", () => {
  it("after a $50 reversal succeeds, $50.01 is refused, $50 is accepted, then nothing more fits (cash and card)", async () => {
    const s = await visit();
    await ensure(s);
    const a = await cardRow(s, 22500);
    const r = await refund(s, { attempt: a }, 5000);
    await finish(r.refund_id!, "succeeded");
    await expect(pay(s, "paid_cash", 5001)).resolves.toMatchObject({ result: "exceeds_balance" });
    await expect(cardRow(s, 5001, "ready")).rejects.toThrow();
    await expect(pay(s, "paid_cash", 5000)).resolves.toMatchObject({ result: "recorded" });
    expect(await outstanding(s)).toBe(0);
    await expect(pay(s, "paid_cash", 1)).resolves.toMatchObject({ result: "exceeds_balance" });
    await expect(cardRow(s, 1, "ready")).rejects.toThrow();
  });
  it("a duplicate submit records one reversal, and a replayed outcome settles nothing twice: the balance reopens once", async () => {
    const s = await visit();
    await ensure(s);
    const a = await cardRow(s, 22500);
    const submission = randomUUID();
    const first = await refund(s, { attempt: a }, 5000, { submission });
    const again = await refund(s, { attempt: a }, 5000, { submission });
    expect(again).toMatchObject({ result: "already_requested", refund_id: first.refund_id });
    expect(await finish(first.refund_id!, "succeeded")).toMatchObject({ result: "succeeded" });
    expect(await finish(first.refund_id!, "succeeded")).toMatchObject({ result: "already_settled" });
    expect((await adminQuery(`select count(*)::int n from public.payment_refunds where studio_id = $1 and not legacy`, [s.studioId])).rows[0].n).toBe(1);
    expect(await outstanding(s)).toBe(5000);
  });
});

describe("0462 audit: who, why and whether it reopened", () => {
  it("a reason is required; the row records the owner, the reason, the submission and reopens_balance", async () => {
    const s = await visit();
    await ensure(s);
    const cash = await pay(s, "paid_cash", 22500);
    for (const reason of ["", "   "]) await expect(refund(s, { external: cash.payment_id as string }, 1000, { reason })).resolves.toMatchObject({ result: "invalid_input" });
    expect(await outstanding(s)).toBe(0);
    const submission = randomUUID();
    const r = await refund(s, { external: cash.payment_id as string }, 1000, { submission, reason: "  wrong service booked  " });
    expect(await refundRow(r.refund_id!)).toMatchObject({
      kind: "payment_reversal", reason: "wrong service booked", submission_id: submission, source: "hone", legacy: false,
      requested_by_practitioner_id: s.practitionerId, reopens_balance: true,
    });
  });
  it("reopens_balance is stamped by the database, never by the caller, and never changes", async () => {
    const s = await visit();
    await ensure(s);
    const cash = await pay(s, "paid_cash", 22500);
    const reduction = await refund(s, { external: cash.payment_id as string }, 1000, { kind: "price_reduction" });
    expect((await refundRow(reduction.refund_id!)).reopens_balance).toBe(false);
    const reversal = await refund(s, { external: cash.payment_id as string }, 1000);
    for (const [id, to] of [[reversal.refund_id, false], [reduction.refund_id, true]] as const) {
      await expect(adminQuery(`update public.payment_refunds set reopens_balance = $2 where id = $1`, [id, to])).rejects.toThrow(/reopens_balance is set when the refund is recorded/);
    }
  });
  it("a reversal not stamped (every row that existed before 0462) adds nothing back, even once succeeded", async () => {
    const s = await visit();
    await ensure(s);
    const cash = await pay(s, "paid_cash", 22500);
    const r = await refund(s, { external: cash.payment_id as string }, 3000);
    expect(await outstanding(s)).toBe(3000);
    const c = new Client({ connectionString: resolveLocalDbUrl() });
    await c.connect();
    try {
      await c.query("begin");
      await c.query("set local session_replication_role = replica");
      await c.query(`update public.payment_refunds set reopens_balance = false where id = $1`, [r.refund_id]);
      await c.query("commit");
    } finally {
      await c.end();
    }
    expect(await outstanding(s)).toBe(0);
  });
});
