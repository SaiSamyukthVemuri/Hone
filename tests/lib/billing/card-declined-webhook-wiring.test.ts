import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => {
  const state = {
    livemode: true,
    selectResult: { data: null as unknown, error: null as unknown },
    updateResult: { data: [] as unknown[], error: null as unknown },
    updateCalls: [] as Record<string, unknown>[],
    rpcCalls: [] as Record<string, unknown>[],
    alerts: [] as Record<string, unknown>[],
    notifies: [] as Record<string, unknown>[],
    notifyThrows: false,
    notifyOutcome: "sent",
  };
  const makeBuilder = () => {
    let isUpdate = false;
    const b: Record<string, unknown> = {
      from: () => b,
      rpc: async (name: string, args: Record<string, unknown>) => {
        if (name !== "reconcile_bound_payment_event") throw new Error(`unexpected RPC ${name}`);
        state.rpcCalls.push({ name, ...args });
        const row = state.selectResult.data as Record<string, unknown>;
        const object = args.p_object as Record<string, unknown>;
        const match = row && row.id === args.p_attempt_id && row.studio_id === args.p_studio_id
          && row.stripe_account_id === args.p_stripe_account_id && row.stripe_livemode === args.p_livemode
          && row.stripe_customer_id === object.customer_id && row.stripe_payment_intent_id === object.payment_intent_id
          && row.amount_cents === object.amount_cents && row.currency === object.currency;
        if (!match) return { data: [{ result: "identity_mismatch" }], error: null };
        if (state.updateResult.data.length && ["ready", "pending_stripe"].includes(String(row.status))) {
          const payload = { status: "failed", failed_at: "2026-10-21T04:00:00Z",
            failure_code: object.failure_code, failure_message_safe: object.failure_message_safe };
          state.updateCalls.push(payload); Object.assign(row, payload);
          return { data: [{ result: "reconciled" }], error: null };
        }
        return { data: [{ result: "zero_rows" }], error: null };
      },
      select: () => b,
      eq: () => b,
      in: () => b,
      update: (payload: Record<string, unknown>) => {
        isUpdate = true;
        state.updateCalls.push(payload);
        return b;
      },
      maybeSingle: () => Promise.resolve(state.selectResult),
      then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
        Promise.resolve(isUpdate ? state.updateResult : state.selectResult).then(
          onF,
          onR,
        ),
    };
    return b;
  };
  return { state, makeBuilder };
});
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => h.makeBuilder(),
}));
vi.mock("@/lib/stripe/server", () => ({
  inferStripeLivemode: () => h.state.livemode,
}));
vi.mock("@/lib/billing/cancel-declined-session-intent", () => ({
  cancelDeclinedSessionIntent: async () => ({ outcome: "not_applicable" }),
}));
vi.mock("@/lib/billing/card-declined-email", () => ({
  notifyClientOfCardDeclineSafely: async (signal: Record<string, unknown>) => {
    h.state.notifies.push(signal);
    if (h.state.notifyThrows) throw new Error("notify exploded");
    return h.state.notifyOutcome;
  },
}));
vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlert: async (a: Record<string, unknown>) => {
    h.state.alerts.push(a);
  },
}));
const { handlePaymentIntentPaymentFailed, ClientEmailRetryError } = await import(
  "@/lib/billing/payment-webhook-reconciliation"
);
const CTX = { studioId: "stud_1", stripeAccountId: "acct_row", livemode: true };
const META = { hone_payment_charge_attempt_id: "att_1", hone_studio_id: "stud_1", hone_client_id: "cli_1", hone_charge_reason: "late_cancellation_fee" };
const event = (objOver: Record<string, unknown> = {}) =>
  ({
    id: "evt_1", type: "payment_intent.payment_failed", account: "acct_row", livemode: true,
    data: { object: {
      id: "pi_row", customer: "cus_row", status: "requires_payment_method", amount: 2500, currency: "cad", metadata: META,
      last_payment_error: { type: "card_error", code: "card_declined", message: "declined", payment_method: { id: "pm_1" } }, ...objOver,
    } },
  }) as never;
const row = (over: Record<string, unknown> = {}) => ({
  id: "att_1", studio_id: "stud_1", client_id: "cli_1", charge_reason: "late_cancellation_fee", status: "pending_stripe",
  stripe_livemode: true, stripe_account_id: "acct_row", stripe_customer_id: "cus_row", stripe_payment_intent_id: "pi_row",
  stripe_charge_id: null, amount_cents: 2500, currency: "cad", charged_at: null, refund_status: null,
  refund_amount_cents: null, refunded_at: null, stripe_refund_id: null, ...over,
});
beforeEach(() => {
  h.state.livemode = true;
  h.state.selectResult = { data: null, error: null };
  h.state.updateResult = { data: [{ id: "att_1" }], error: null };
  h.state.updateCalls = [];
  h.state.rpcCalls = [];
  h.state.alerts = [];
  h.state.notifies = [];
  h.state.notifyThrows = false;
  h.state.notifyOutcome = "sent";
});
describe("payment_failed webhook hands a recorded card decline to the client email", () => {
  it("after the attempt is reconciled to failed", async () => {
    h.state.selectResult = { data: row(), error: null };
    await handlePaymentIntentPaymentFailed(event(), CTX);
    expect(h.state.updateCalls[0]).toMatchObject({ status: "failed" });
    expect(h.state.notifies).toHaveLength(1);
    expect(h.state.notifies[0]).toMatchObject({ attemptId: "att_1", studioId: "stud_1" });
    expect((h.state.notifies[0].paymentIntent as { id: string }).id).toBe("pi_row");
  });
  it("when the charge path already recorded the failure (the event arrives second)", async () => {
    h.state.selectResult = { data: row({ status: "failed" }), error: null };
    const out = await handlePaymentIntentPaymentFailed(event(), CTX);
    expect(out).toMatchObject({ alreadyFailed: true });
    expect(h.state.notifies).toHaveLength(1);
  });
  it("never for an unresolved outcome (not a verified decline)", async () => {
    h.state.selectResult = { data: row(), error: null };
    const out = await handlePaymentIntentPaymentFailed(event({ status: "processing" }), CTX);
    expect(out).toMatchObject({ providerOutcomeUnresolved: true });
    expect(h.state.notifies).toHaveLength(0);
  });
  it("never when the row is in the other Stripe mode", async () => {
    h.state.livemode = false;
    h.state.selectResult = { data: row({ stripe_livemode: true }), error: null };
    await handlePaymentIntentPaymentFailed(event(), { ...CTX, livemode: false });
    expect(h.state.notifies).toHaveLength(0);
  });
  it("never when Hone holds the row as succeeded", async () => {
    h.state.selectResult = { data: row({ status: "succeeded" }), error: null };
    await handlePaymentIntentPaymentFailed(event(), CTX);
    expect(h.state.notifies).toHaveLength(0);
  });
  it("an email failure never fails the webhook or changes the reconciliation", async () => {
    h.state.notifyThrows = true;
    h.state.selectResult = { data: row(), error: null };
    await expect(handlePaymentIntentPaymentFailed(event(), CTX)).resolves.toMatchObject({ attemptId: "att_1", eventType: "payment_intent.payment_failed" });
    expect(h.state.updateCalls[0]).toMatchObject({ status: "failed" });
  });
  it("a temporary provider failure asks Stripe to redeliver, after the decline is recorded, and the redelivery hands off again", async () => {
    h.state.notifyOutcome = "send_retry";
    const data = row();
    h.state.selectResult = { data, error: null };
    await expect(handlePaymentIntentPaymentFailed(event(), CTX)).rejects.toBeInstanceOf(ClientEmailRetryError);
    expect(h.state.updateCalls).toHaveLength(1);
    expect(data.status).toBe("failed");
    h.state.notifyOutcome = "duplicate";
    await expect(handlePaymentIntentPaymentFailed(event(), CTX)).resolves.toMatchObject({ alreadyFailed: true });
    expect(h.state.notifies).toHaveLength(2);
    expect(h.state.updateCalls).toHaveLength(1);
  });
  it.each(["send_failed", "claim_failed", "read_failed", "studio_switch_off", "suppressed", "error"])("the final outcome %s never asks for a redelivery", async (outcome) => {
    h.state.notifyOutcome = outcome;
    h.state.selectResult = { data: row(), error: null };
    await expect(handlePaymentIntentPaymentFailed(event(), CTX)).resolves.toMatchObject({ attemptId: "att_1" });
  });
});
