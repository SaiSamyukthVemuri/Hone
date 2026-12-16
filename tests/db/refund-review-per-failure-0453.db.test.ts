import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asUser, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

const created: string[] = [];
afterAll(async () => {
  for (const id of created) {
    for (const t of ["payment_refund_failure_reviews", "payment_refunds"]) {
      await adminQuery(`alter table public.${t} disable trigger ${t}_guard_trg`).catch(() => undefined);
      await adminQuery(`delete from public.${t} where studio_id = $1`, [id]).catch(() => undefined);
      await adminQuery(`alter table public.${t} enable trigger ${t}_guard_trg`).catch(() => undefined);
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
// The older refund path on the attempt's own columns: claim (pending_stripe), then a refusal that records no Stripe refund id or event id.
const startOlderRefund = (a: string) => adminQuery(
  `update public.payment_charge_attempts set refund_status='pending_stripe', refund_amount_cents=amount_cents,
          refund_idempotency_key='hone:payment_refund:'||id||':v1', refund_failure_code=null, refund_failure_message_safe=null where id=$1`, [a]);
const failOlderRefund = (a: string) => adminQuery(
  `update public.payment_charge_attempts set refund_status='failed', refund_failure_code='card_declined',
          refund_failure_message_safe='Stripe refused this refund.' where id=$1`, [a]);
const legacyRow = async (a: string) =>
  (await adminQuery(`select id, status, stripe_refund_id, stripe_refund_event_id from public.payment_refunds where attempt_id=$1 and legacy`, [a])).rows;
const mark = (s: PaymentScenario, refundId: string) =>
  asUser(s.practitionerUserId, (q) => q(`select * from public.mark_payment_refund_reviewed($1,$2)`, [s.studioId, refundId])).then((r) => r.rows[0].result as string);
const counted = (s: PaymentScenario) =>
  asUser(s.practitionerUserId, (q) => q(`select refund_id from public.get_payment_refund_failure_reviews($1,$2::uuid[])`, [s.studioId, [s.appointmentId]]))
    .then((r) => r.rows.map((x) => x.refund_id as string));

describe("0453 a review mark on a legacy refund row counts for one failure only (HON-199)", () => {
  it("one legacy row fails twice with no Stripe ids: the second failure needs review again, and can then be marked", async () => {
    const { s, a } = await paidVisit();
    await startOlderRefund(a);
    await failOlderRefund(a);
    const first = await legacyRow(a);
    expect(first).toEqual([{ id: expect.any(String), status: "failed", stripe_refund_id: null, stripe_refund_event_id: null }]);
    const legacy = first[0].id as string;
    expect(await mark(s, legacy)).toBe("reviewed");
    expect(await counted(s)).toEqual([legacy]);

    await startOlderRefund(a);
    expect((await legacyRow(a))[0].status).toBe("pending_stripe");
    await failOlderRefund(a);
    expect(await legacyRow(a)).toEqual([{ id: legacy, status: "failed", stripe_refund_id: null, stripe_refund_event_id: null }]);

    expect(await counted(s)).toEqual([]);
    expect(await mark(s, legacy)).toBe("reviewed");
    expect(await counted(s)).toEqual([legacy]);
    expect(await mark(s, legacy)).toBe("already_reviewed");
  });

  it("the failure generation moves only on a transition into failed", async () => {
    const { a } = await paidVisit();
    await startOlderRefund(a);
    await failOlderRefund(a);
    const gen = async () => (await adminQuery(`select failure_seq from public.payment_refunds where attempt_id=$1 and legacy`, [a])).rows[0].failure_seq as number;
    const g1 = await gen();
    await startOlderRefund(a);
    expect(await gen()).toBe(g1);
    await failOlderRefund(a);
    expect(await gen()).toBe(g1 + 1);
  });
});
