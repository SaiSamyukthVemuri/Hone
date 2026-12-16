import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, describe, expect, it, vi } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { adminQuery, asUser, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";
vi.mock("server-only", () => ({}));
const { expireStalePreparedCharges, PREPARED_CHARGE_EXPIRED_REASON } = await import("@/lib/billing/prepared-charge-expiry");

// Sam, 16 Dec 2026 (#2301): the 24-hour expiry of an unsent prepared charge is
// recorded through the real triggers on payment_charge_attempts, deletes
// nothing, and leaves what the client owes unchanged.
if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
const admin = createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const created: string[] = [];
const HOUR = 60 * 60 * 1000;

async function visit(): Promise<PaymentScenario> {
  const s = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt: "none", bookedService: { name: "Synthetic service", priceCents: 22500 } });
  created.push(s.studioId);
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'`);
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing`, [s.studioId]);
  await asUser(s.practitionerUserId, (q) => q(`select * from public.ensure_visit_bill($1,$2,null,null,false)`, [s.studioId, s.appointmentId]));
  return s;
}
const position = (s: PaymentScenario) =>
  asUser(s.practitionerUserId, (q) => q(`select * from public.get_visit_payment_position($1,$2)`, [s.studioId, s.appointmentId])).then((r) => r.rows[0]);
async function attempt(s: PaymentScenario, status: "ready" | "pending_stripe", ageMs: number) {
  const id = (await adminQuery(
    `insert into public.payment_charge_attempts
       (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode, stripe_account_id,
        client_payment_method_id, card_authorization_signature_id, stripe_payment_intent_id, stripe_idempotency_key, visit_bill_id, submission_id)
     select $1,'session_payment',$2,$3,$4,$5,10000,'cad',$6,false,'acct_synthetic_test',
        (select id from public.client_payment_methods where client_id=$2 and studio_id=$1 limit 1),
        (select id from public.client_consent_signatures where client_id=$2 and studio_id=$1 order by template_version desc limit 1),
        $7, $8, (select id from public.visit_bills where studio_id=$1 and appointment_id=$4), $9
     returning id`,
    [s.studioId, s.clientId, s.sessionId, s.appointmentId, s.practitionerId, status,
     status === "pending_stripe" ? `pi_test_${randomUUID().slice(0, 12)}` : null,
     status === "pending_stripe" ? `hone:session_payment:${randomUUID()}:v1` : null, randomUUID()],
  )).rows[0].id as string;
  await adminQuery(`update public.payment_charge_attempts set created_at = now() - make_interval(secs => $2::double precision / 1000) where id = $1`, [id, ageMs]);
  return id;
}
const row = (id: string) =>
  adminQuery(`select status, amount_cents, tax_cents, cancelled_at, cancelled_by_practitioner_id, cancelled_reason, stripe_payment_intent_id from public.payment_charge_attempts where id = $1`, [id]).then((r) => r.rows[0]);

afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'split_payments' and studio_id = any($1::uuid[])`, [created]).catch(() => undefined);
  await closePool();
});

describe("prepared-charge expiry against the real schema", () => {
  it("a ready charge 25 hours old is cancelled through the triggers, kept, and the client still owes the same", async () => {
    const s = await visit();
    const id = await attempt(s, "ready", 25 * HOUR);
    const before = await row(id);
    const owedBefore = await position(s);
    const r = await expireStalePreparedCharges(admin as never, { studioId: s.studioId, sessionId: s.sessionId! });
    expect(r).toEqual({ ok: true, expired: 1 });
    const after = await row(id);
    expect(after).toMatchObject({ status: "cancelled", cancelled_by_practitioner_id: null, cancelled_reason: PREPARED_CHARGE_EXPIRED_REASON, amount_cents: before.amount_cents, tax_cents: before.tax_cents });
    expect(after.cancelled_at).not.toBeNull();
    const owedAfter = await position(s);
    expect(owedAfter.total_cents).toBe(owedBefore.total_cents);
    expect(owedAfter.confirmed_cents).toBe(owedBefore.confirmed_cents);
    expect(owedAfter.card_cents).toBe(owedBefore.card_cents);
    expect(owedAfter.refunded_cents).toBe(owedBefore.refunded_cents);
    expect(owedAfter.outstanding_cents).toBeGreaterThanOrEqual(owedBefore.outstanding_cents);
    expect(owedAfter.outstanding_cents).toBe(owedAfter.total_cents - owedAfter.confirmed_cents - owedAfter.pending_cents - owedAfter.card_cents + owedAfter.refunded_cents);
  });

  it("a ready charge under 24 hours old is untouched", async () => {
    const s = await visit();
    const id = await attempt(s, "ready", 23 * HOUR);
    expect(await expireStalePreparedCharges(admin as never, { studioId: s.studioId, sessionId: s.sessionId! })).toEqual({ ok: true, expired: 0 });
    expect((await row(id)).status).toBe("ready");
  });

  it("a charge already sent to Stripe never expires, however old", async () => {
    const s = await visit();
    const id = await attempt(s, "pending_stripe", 30 * 24 * HOUR);
    expect(await expireStalePreparedCharges(admin as never, { studioId: s.studioId, attemptId: id })).toEqual({ ok: true, expired: 0 });
    expect(await row(id)).toMatchObject({ status: "pending_stripe", cancelled_at: null, cancelled_reason: null });
  });

  it("after expiry a fresh preparation for the same session is accepted by the one-active-attempt index", async () => {
    const s = await visit();
    await attempt(s, "ready", 25 * HOUR);
    await expireStalePreparedCharges(admin as never, { studioId: s.studioId, sessionId: s.sessionId! });
    const fresh = await attempt(s, "ready", 0);
    expect((await row(fresh)).status).toBe("ready");
    const rows = await adminQuery(`select status from public.payment_charge_attempts where studio_id = $1 order by created_at`, [s.studioId]);
    expect(rows.rows.map((x) => x.status)).toEqual(["cancelled", "ready"]);
  });
});
