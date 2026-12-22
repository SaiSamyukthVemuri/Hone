import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, describe, expect, it, vi } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { adminQuery, asUser, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";
vi.mock("server-only", () => ({}));
const { expireStalePreparedCharges } = await import("@/lib/billing/prepared-charge-expiry");

if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
const admin = createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const created: string[] = [];
const HOUR = 60 * 60 * 1000;

async function billedVisit(): Promise<PaymentScenario> {
  const s = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt: "none", bookedService: { name: "Synthetic service", priceCents: 22500 } });
  created.push(s.studioId);
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'`);
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing`, [s.studioId]);
  await asUser(s.practitionerUserId, (q) => q(`select * from public.ensure_visit_bill($1,$2,null,null,false)`, [s.studioId, s.appointmentId]));
  return s;
}
async function liveReadyPreparation(s: PaymentScenario, ageMs: number) {
  const id = (await adminQuery(
    `insert into public.payment_charge_attempts
       (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode, stripe_account_id,
        client_payment_method_id, card_authorization_signature_id, visit_bill_id, submission_id)
     select $1,'session_payment',$2,$3,$4,$5,10000,'cad','ready',true,'acct_synthetic_test',
        (select id from public.client_payment_methods where client_id=$2 and studio_id=$1 limit 1),
        (select id from public.client_consent_signatures where client_id=$2 and studio_id=$1 order by template_version desc limit 1),
        (select id from public.visit_bills where studio_id=$1 and appointment_id=$4), $6
     returning id`,
    [s.studioId, s.clientId, s.sessionId, s.appointmentId, s.practitionerId, randomUUID()],
  )).rows[0].id as string;
  await adminQuery(`update public.payment_charge_attempts set created_at = now() - make_interval(secs => $2::double precision / 1000) where id = $1`, [id, ageMs]);
  return id;
}
const recordCash = (s: PaymentScenario, cents: number) =>
  asUser(s.practitionerUserId, (q) => q(`select * from public.record_visit_external_payment($1,$2,'paid_cash',$3,$4,null)`, [s.studioId, s.appointmentId, cents, randomUUID()]))
    .then((r) => r.rows[0].result as string);
const expireAsRecordExternalPaymentDoes = (s: PaymentScenario) =>
  expireStalePreparedCharges(admin as never, { studioId: s.studioId, appointmentId: s.appointmentId, chargeReason: "session_payment" });

afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'split_payments' and studio_id = any($1::uuid[])`, [created]).catch(() => undefined);
  await closePool();
});

describe("cash on a split-bill visit after a card preparation goes stale (#2301, Codex P2)", () => {
  it("without the expiry write, the command still counts a 25-hour-old preparation and refuses the freed amount", async () => {
    const s = await billedVisit();
    await liveReadyPreparation(s, 25 * HOUR);
    expect(await recordCash(s, 22500)).toBe("exceeds_balance");
  });

  it("after the action's expiry write, cash for the whole bill is accepted and the preparation is cancelled, not deleted", async () => {
    const s = await billedVisit();
    const id = await liveReadyPreparation(s, 25 * HOUR);
    expect(await expireAsRecordExternalPaymentDoes(s)).toEqual({ ok: true, expired: 1 });
    expect(await recordCash(s, 22500)).toBe("recorded");
    expect((await adminQuery(`select status from public.payment_charge_attempts where id = $1`, [id])).rows[0].status).toBe("cancelled");
  });

  it("a preparation under 24 hours old still holds its amount after the same write", async () => {
    const s = await billedVisit();
    const id = await liveReadyPreparation(s, 23 * HOUR);
    expect(await expireAsRecordExternalPaymentDoes(s)).toEqual({ ok: true, expired: 0 });
    expect(await recordCash(s, 22500)).toBe("exceeds_balance");
    expect(await recordCash(s, 12500)).toBe("recorded");
    expect((await adminQuery(`select status from public.payment_charge_attempts where id = $1`, [id])).rows[0].status).toBe("ready");
  });
});
