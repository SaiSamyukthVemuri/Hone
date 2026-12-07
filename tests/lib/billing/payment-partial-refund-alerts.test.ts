import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// A split visit's partial card refund that Hone cannot settle must reach the operator, as the older whole-payment refund already does
// (payment-refund.ts: payment_refund_stripe_unknown_outcome, payment_refund_succeeded_write_failed). Otherwise a refund whose answer was lost,
// or money Stripe returned that the ledger never recorded, is visible only to an owner who happens to reopen that visit.
// Synthetic ids only.

const S = vi.hoisted(() => ({
  create: vi.fn(),
  list: vi.fn(),
  retrieve: vi.fn(),
  alerts: [] as Array<Record<string, unknown>>,
  finishFails: false,
}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/stripe/session-payment-stripe", () => ({
  getSessionPaymentStripe: async () => ({ refunds: { create: S.create, list: S.list, retrieve: S.retrieve } }),
}));
vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlert: async (a: Record<string, unknown>) => {
    S.alerts.push(a);
  },
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: "att-1", studio_id: "st-1", client_id: "c-1", status: "succeeded", stripe_charge_id: "ch_1", stripe_account_id: "acct_1", stripe_livemode: false, charge_reason: "session_payment" } }) }) }) }) }),
    rpc: async (name: string) =>
      name === "finish_payment_refund" && S.finishFails ? { data: null, error: { code: "57014" } } : { data: [{ result: "x" }], error: null },
  }),
}));

import Stripe from "stripe";
import { isPaymentManualReviewEvent } from "@/lib/billing/payment-manual-review";
import { refundCardPaymentPartial, type PendingRefundRow } from "@/lib/billing/payment-partial-refund";

const row = (stripeRefundId: string | null = null): PendingRefundRow => ({
  id: "rf-1", studioId: "st-1", attemptId: "att-1", amountCents: 4000, status: "pending_stripe", source: "hone",
  requestedAt: new Date(Date.now() - 1000).toISOString(), stripeRefundId,
});
const made = { id: "re_1", status: "succeeded", charge: "ch_1", metadata: { hone_payment_refund_id: "rf-1" } };

beforeEach(() => {
  S.create.mockReset(); S.list.mockReset(); S.retrieve.mockReset();
  S.alerts.length = 0;
  S.finishFails = false;
});

describe("a partial card refund Hone cannot settle raises one critical alert in the manual-review queue", () => {
  it("a lost answer from Stripe (connection error) alerts: the row stays pending and the money may have moved", async () => {
    S.create.mockRejectedValue(new Stripe.errors.StripeConnectionError({ message: "synthetic" } as never));
    const out = await refundCardPaymentPartial({ row: row(), feeReturnedCents: null });
    expect(out.outcome).toBe("unknown");
    expect(S.alerts).toHaveLength(1);
    const a = S.alerts[0];
    expect(a.severity).toBe("critical");
    expect(a.event).toBe("payment_refund_partial_stripe_unknown_outcome");
    expect(isPaymentManualReviewEvent(a.event as string)).toBe(true);
    expect(a.studioId).toBe("st-1");
    expect(a.safeDetails).toMatchObject({ payment_refund_id: "rf-1", attempt_id: "att-1", refund_idempotency_key: "hone:payment_refund:rf-1" });
  });

  it("Stripe returned the money but the ledger write failed: a different critical alert, never silent", async () => {
    S.create.mockResolvedValue(made);
    S.finishFails = true;
    const out = await refundCardPaymentPartial({ row: row(), feeReturnedCents: null });
    expect(out.outcome).toBe("unknown");
    expect(S.alerts).toHaveLength(1);
    expect(S.alerts[0].severity).toBe("critical");
    expect(S.alerts[0].event).toBe("payment_refund_partial_succeeded_write_failed");
    expect(isPaymentManualReviewEvent(S.alerts[0].event as string)).toBe(true);
    expect(S.alerts[0].safeDetails).toMatchObject({ payment_refund_id: "rf-1", stripe_refund_id: "re_1" });
  });

  it("Stripe reported the refund failed but the ledger write failed: alerted, so the reserved amount is not held silently", async () => {
    S.retrieve.mockResolvedValue({ ...made, status: "failed", failure_reason: "lost_or_stolen_card" });
    S.finishFails = true;
    expect((await refundCardPaymentPartial({ row: row("re_1"), feeReturnedCents: null })).outcome).toBe("unknown");
    expect(S.alerts.map((a) => a.event)).toEqual(["payment_refund_partial_failed_write_failed"]);
  });

  it("a stored Stripe refund that names another charge is not trusted, and is alerted", async () => {
    S.retrieve.mockResolvedValue({ ...made, charge: "ch_other" });
    const out = await refundCardPaymentPartial({ row: row("re_1"), feeReturnedCents: null });
    expect(out.outcome).toBe("unknown");
    expect(S.alerts).toHaveLength(1);
    expect(S.alerts[0].severity).toBe("critical");
  });

  it("ordinary outcomes raise nothing: a settled success, a definitive refusal, and a refund Stripe still holds as pending", async () => {
    S.create.mockResolvedValue(made);
    expect((await refundCardPaymentPartial({ row: row(), feeReturnedCents: null })).outcome).toBe("succeeded");
    S.list.mockResolvedValue({ data: [], has_more: false });
    S.create.mockRejectedValue(Stripe.errors.StripeError.generate({ type: "invalid_request_error", code: "charge_already_refunded", message: "synthetic", statusCode: 400 } as never));
    expect((await refundCardPaymentPartial({ row: row(), feeReturnedCents: null })).outcome).toBe("failed");
    S.retrieve.mockResolvedValue({ ...made, status: "pending" });
    expect((await refundCardPaymentPartial({ row: row("re_1"), feeReturnedCents: null })).outcome).toBe("unknown");
    expect(S.alerts).toEqual([]);
  });

  it("the alert carries ids only: no Stripe message, no amount text from the browser", async () => {
    S.create.mockRejectedValue(new Error("Card 4242 for alice@example.com"));
    await refundCardPaymentPartial({ row: row(), feeReturnedCents: null });
    expect(JSON.stringify(S.alerts)).not.toMatch(/alice|4242/);
  });
});
