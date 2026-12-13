import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { adminQuery, asUser, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario } from "./helpers/payment-seed";

afterAll(closePool);

it("lowers the bill during a pending card price reduction and restores it if the refund fails", async () => {
  const visit = await seedQuickCheckoutScenario({
    appointmentStatus: "completed",
    withSession: true,
    attempt: "none",
    bookedService: { name: "Synthetic service", priceCents: 22500 },
  });
  const scope = [visit.studioId, visit.appointmentId];
  const stripeId = randomUUID().replaceAll("-", "");
  let enabledPilot = false;

  try {
    const enabled = await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off' returning key`);
    enabledPilot = enabled.rows.length > 0;
    await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1)`, [visit.studioId]);

    const initial = await asUser(visit.practitionerUserId, (q) => q(`select * from public.ensure_visit_bill($1,$2,null,null,false)`, scope));
    expect(initial.rows[0]).toMatchObject({ result: "created", total_cents: 22500 });

    const card = await adminQuery(
      `insert into public.payment_charge_attempts
         (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status,
          stripe_livemode, stripe_account_id, client_payment_method_id, card_authorization_signature_id, stripe_payment_intent_id, stripe_charge_id, charged_at)
       select $1,'session_payment',$2,$3,$4,$5,22500,'cad','succeeded',true,'acct_synthetic_live',
          (select id from public.client_payment_methods where client_id=$2 and studio_id=$1 limit 1),
          (select id from public.client_consent_signatures where client_id=$2 and studio_id=$1 order by template_version desc limit 1),
          $6,$7,now()
       returning id`,
      [visit.studioId, visit.clientId, visit.sessionId, visit.appointmentId, visit.practitionerId, `pi_test_${stripeId}`, `ch_test_${stripeId}`],
    );

    const request = await asUser(visit.practitionerUserId, (q) => q(
      `select * from public.request_payment_refund($1,$2,$3,null,5000,'price_reduction','Synthetic refund',$4)`,
      [...scope, card.rows[0].id, randomUUID()],
    ));
    expect(request.rows[0]).toMatchObject({ result: "requested", status: "pending_stripe" });
    expect(request.rows[0].bill_id).not.toBe(initial.rows[0].bill_id);

    const position = await asUser(visit.practitionerUserId, (q) => q(`select * from public.get_visit_payment_position($1,$2)`, scope));
    expect(position.rows[0]).toMatchObject({
      bill_id: request.rows[0].bill_id, total_cents: 17500, card_cents: 22500, refunded_cents: 0, outstanding_cents: 0,
    });

    const failure = await adminQuery(`select * from public.finish_payment_refund($1,'failed',null,'failed','card_declined','Declined',null)`, [request.rows[0].refund_id]);
    expect(failure.rows[0]).toMatchObject({ result: "failed", status: "failed" });
    const restored = await asUser(visit.practitionerUserId, (q) => q(`select * from public.get_visit_payment_position($1,$2)`, scope));
    expect(restored.rows[0]).toMatchObject({ total_cents: 22500, card_cents: 22500, refunded_cents: 0, outstanding_cents: 0 });
    expect(restored.rows[0].bill_id).not.toBe(request.rows[0].bill_id);
  } finally {
    await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'split_payments' and studio_id = $1`, [visit.studioId]);
    if (enabledPilot) await adminQuery(`update public.platform_rollouts set mode = 'off' where key = 'split_payments' and mode = 'pilot'`);
    await cleanupPaymentScenario(visit.studioId);
  }
});
