import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asRole, asUser, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

// 0557 (HON-311): the refund confirmation email reads its refund through a studio-scoped, service-role-only read, and measures
// its age from settled_at, which only the settlement itself stamps. Synthetic studios only.

const created: string[] = [];
afterAll(async () => {
  for (const id of created) {
    for (const t of ["payment_refunds", "visit_external_payments"]) {
      await adminQuery(`alter table public.${t} disable trigger user`).catch(() => undefined);
      await adminQuery(`delete from public.${t} where studio_id = $1`, [id]).catch(() => undefined);
      await adminQuery(`alter table public.${t} enable trigger user`).catch(() => undefined);
    }
    await cleanupPaymentScenario(id).catch(() => undefined);
  }
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'split_payments' and studio_id = any($1::uuid[])`, [created]).catch(() => undefined);
  await closePool();
});

let seq = 0;
const tok = () => `${Date.now().toString(36)}${(seq++).toString(36)}${randomUUID().replace(/-/g, "").slice(0, 8)}`;
async function paidVisit(): Promise<{ s: PaymentScenario; a: string }> {
  const s = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt: "none", bookedService: { name: "Synthetic service", priceCents: 22500 } });
  created.push(s.studioId);
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'`);
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing`, [s.studioId]);
  await asUser(s.practitionerUserId, (q) => q(`select * from public.ensure_visit_bill($1,$2,null,null,false)`, [s.studioId, s.appointmentId]));
  const a = (await adminQuery(
    `insert into public.payment_charge_attempts
       (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode,
        client_payment_method_id, card_authorization_signature_id, stripe_payment_intent_id, stripe_charge_id, charged_at, submission_id)
     select $1,'session_payment',$2,$3,$4,$5,10000,'cad','succeeded',false,
        (select id from public.client_payment_methods where client_id=$2 and studio_id=$1 limit 1),
        (select id from public.client_consent_signatures where client_id=$2 and studio_id=$1 order by template_version desc limit 1),
        $6,$7,now(),$8 returning id`,
    [s.studioId, s.clientId, s.sessionId, s.appointmentId, s.practitionerId, `pi_test_${tok()}`, `ch_test_${tok()}`, randomUUID()],
  )).rows[0].id as string;
  return { s, a };
}
const pendingCardRefund = async (s: PaymentScenario, a: string, cents = 4000) => {
  const stripeId = `re_${tok()}`;
  const id = (await adminQuery(
    `insert into public.payment_refunds (studio_id, appointment_id, attempt_id, amount_cents, currency, kind, reason, status, stripe_refund_id, submission_id)
     values ($1,$2,$3,$4,'cad','payment_reversal','Synthetic reason','pending_stripe',$5,$6) returning id`,
    [s.studioId, s.appointmentId, a, cents, stripeId, randomUUID()])).rows[0].id as string;
  return { id, stripeId };
};
const settle = (id: string, status = "succeeded") => adminQuery(`update public.payment_refunds set status = $2 where id = $1`, [id, status]);
const row = (id: string) => adminQuery(`select status, settled_at from public.payment_refunds where id = $1`, [id]).then((r) => r.rows[0]);
const read = (studio: string, refund: string) =>
  asRole("service_role", (q) => q(`select * from public.read_payment_refund_for_email($1,$2)`, [studio, refund])).then((r) => r.rows);

describe("0557 settled_at is stamped by the settlement, never written", () => {
  it("a pending card refund has no settled_at; the move to succeeded stamps it, after the request time", async () => {
    const { s, a } = await paidVisit();
    const { id } = await pendingCardRefund(s, a);
    expect((await row(id)).settled_at).toBeNull();
    await settle(id);
    const r = await row(id);
    expect(r.status).toBe("succeeded");
    expect(r.settled_at).toBeInstanceOf(Date);
  });
  it("a failed refund is never stamped", async () => {
    const { s, a } = await paidVisit();
    const { id } = await pendingCardRefund(s, a);
    await settle(id, "failed");
    expect(await row(id)).toEqual({ status: "failed", settled_at: null });
  });
  it("a direct write that sets or changes settled_at is refused, even by the database owner, and the row is unchanged", async () => {
    const { s, a } = await paidVisit();
    const { id } = await pendingCardRefund(s, a);
    await expect(adminQuery(`update public.payment_refunds set settled_at = now() where id = $1`, [id])).rejects.toThrow(/settled_at is stamped/);
    await settle(id);
    const before = (await row(id)).settled_at as Date;
    await expect(adminQuery(`update public.payment_refunds set settled_at = settled_at - interval '30 days' where id = $1`, [id]))
      .rejects.toThrow(/settled_at is stamped/);
    expect((await row(id)).settled_at).toEqual(before);
    await expect(adminQuery(
      `insert into public.payment_refunds (studio_id, appointment_id, attempt_id, amount_cents, currency, kind, reason, status, submission_id, settled_at)
       values ($1,$2,$3,100,'cad','payment_reversal','Synthetic reason','pending_stripe',$4, now())`,
      [s.studioId, s.appointmentId, a, randomUUID()])).rejects.toThrow(/settled_at is stamped/);
  });
  it("authenticated and service_role cannot update the column at all", async () => {
    for (const role of ["authenticated", "service_role"] as const) {
      const ok = await asRole(role, (q) => q(`select has_column_privilege($1, 'public.payment_refunds', 'settled_at', 'update') ok`, [role]));
      expect(ok.rows[0].ok).toBe(false);
    }
  });
  it("the stamp trigger fires after payment_refunds_guard_trg, so it stamps the move the guard accepted", async () => {
    const names = (await adminQuery(
      `select tgname from pg_trigger where tgrelid = 'public.payment_refunds'::regclass and not tgisinternal
         and tgname in ('payment_refunds_guard_trg', 'payment_refunds_settled_at_trg') order by tgname collate "C"`)).rows.map((r) => r.tgname);
    expect(names).toEqual(["payment_refunds_guard_trg", "payment_refunds_settled_at_trg"]);
    const { s, a } = await paidVisit();
    const { id } = await pendingCardRefund(s, a);
    await settle(id);
    await expect(settle(id, "failed")).rejects.toThrow(/a settled refund is final/);
    expect((await row(id)).status).toBe("succeeded");
  });
});

describe("0557 read_payment_refund_for_email is service-role only and studio-scoped", () => {
  it("service_role reads the refund with its settlement time and no reason; a direct table read is still refused", async () => {
    const { s, a } = await paidVisit();
    const { id } = await pendingCardRefund(s, a);
    await settle(id);
    const rows = await read(s.studioId, id);
    expect(rows).toEqual([expect.objectContaining({ id, studio_id: s.studioId, attempt_id: a, amount_cents: 4000, currency: "cad", status: "succeeded",
      settled_at: expect.any(Date), external_payment_id: null, external_method: null, external_amount_cents: null })]);
    expect(Object.keys(rows[0])).not.toContain("reason");
    await expect(asRole("service_role", (q) => q(`select id from public.payment_refunds where id = $1`, [id]))).rejects.toThrow(/permission denied/);
  });
  it("an e-transfer refund recorded by the studio is stamped at once and read with its payment's method, amount and currency", async () => {
    const { s } = await paidVisit();
    const bill = (await adminQuery(`select id from public.visit_bills where appointment_id = $1 and superseded_at is null`, [s.appointmentId])).rows[0].id;
    const e = (await adminQuery(
      `insert into public.visit_external_payments (studio_id, appointment_id, bill_id, method, amount_cents, currency, state, submission_id, recorded_by_practitioner_id)
       values ($1,$2,$3,'paid_e_transfer',5000,'cad','pending_confirmation',$4,$5) returning id`,
      [s.studioId, s.appointmentId, bill, randomUUID(), s.practitionerId])).rows[0].id as string;
    await adminQuery(`update public.visit_external_payments set state = 'confirmed', confirmed_by_practitioner_id = $2, confirmed_at = now() where id = $1`,
      [e, s.practitionerId]);
    const id = (await adminQuery(
      `insert into public.payment_refunds (studio_id, appointment_id, external_payment_id, amount_cents, currency, kind, reason, status, submission_id,
                                           confirmed_by_practitioner_id)
       values ($1,$2,$3,1250,'cad','payment_reversal','Synthetic reason','succeeded',$4,$5) returning id`,
      [s.studioId, s.appointmentId, e, randomUUID(), s.practitionerId])).rows[0].id as string;
    expect(await read(s.studioId, id)).toEqual([expect.objectContaining({ id, external_payment_id: e, external_method: "paid_e_transfer",
      external_appointment_id: s.appointmentId, external_amount_cents: 5000, external_currency: "cad", settled_at: expect.any(Date) })]);
    await expect(asRole("service_role", (q) => q(`select id from public.visit_external_payments where id = $1`, [e]))).rejects.toThrow(/permission denied/);
  });
  it("returns nothing for another studio's refund, or for an unknown id", async () => {
    const { s, a } = await paidVisit();
    const other = await paidVisit();
    const { id } = await pendingCardRefund(s, a);
    expect(await read(other.s.studioId, id)).toEqual([]);
    expect(await read(s.studioId, randomUUID())).toEqual([]);
  });
  it("the Stripe-id lookup returns only this studio's refunds", async () => {
    const { s, a } = await paidVisit();
    const other = await paidVisit();
    const mine = await pendingCardRefund(s, a);
    const theirs = await pendingCardRefund(other.s, other.a);
    const ids = await asRole("service_role", (q) => q(`select id from public.read_payment_refund_ids_for_email($1,$2::text[])`,
      [s.studioId, [mine.stripeId, theirs.stripeId]])).then((r) => r.rows.map((x) => x.id));
    expect(ids).toEqual([mine.id]);
  });
  it("anon and authenticated cannot execute either read", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      for (const fn of ["public.read_payment_refund_for_email(uuid,uuid)", "public.read_payment_refund_ids_for_email(uuid,text[])"]) {
        const ok = await asRole(role, (q) => q(`select has_function_privilege($1, $2, 'execute') ok`, [role, fn]));
        expect(ok.rows[0].ok).toBe(false);
      }
    }
  });
});
