import { describe, expect, it, vi } from "vitest";
import { alertAfterBillingApply } from "@/lib/subscriptions/paid-studio-alert";
import type { PaidInvoiceCommand } from "@/lib/subscriptions/paid-signup";

// QA-P13-01 (synthetic ids only). A collected invoice that apply_hone_billing_invoice or apply_hone_restart_invoice
// refuses (a second completed Checkout for a paid purchase, a late first invoice for an expired attempt, a renewal of
// a released held purchase) leaves no database row, and the webhook answers 200 so Stripe stops retrying. The alert
// step is the only place an operator can learn that someone paid for nothing, so the alert must be durable.

const ATTEMPT = "0c7b1a8e-2f4d-4e6a-9b1c-3d5e7f9a1b2c";
const base: PaidInvoiceCommand = {
  p_event: "evt_qa_p13",
  p_attempt: ATTEMPT,
  p_user: "9d2c4b6a-1e3f-4a5b-8c7d-6e5f4a3b2c1d",
  p_plan: "solo",
  p_customer: "cus_qa_p13_second",
  p_subscription: "sub_qa_p13_second",
  p_invoice: "in_qa_p13_second",
  p_kind: "initial_paid",
  p_event_at: "2026-12-13T12:00:00.000Z",
};

const notHeld = async () => "already_provisioned";

function capture(persisted = true) {
  const drain = vi.fn(async () => "settled" as const);
  const record = vi.fn(async (_alert: Record<string, unknown>) => persisted);
  return { drain, record };
}

describe("QA-P13-01: a collected invoice the database refuses reaches an operator", () => {
  it("a refused first payment records one durable operator alert naming the attempt, subscription and invoice", async () => {
    const c = capture();
    await alertAfterBillingApply(base, "refused", c.drain, c.record, notHeld);
    expect(c.drain).not.toHaveBeenCalled();
    expect(c.record).toHaveBeenCalledTimes(1);
    expect(c.record.mock.calls[0][0]).toEqual({
      event: "paid_invoice_refused_for_operator",
      stripeEventId: "evt_qa_p13",
      details: {
        attempt_id: ATTEMPT,
        subscription_id: "sub_qa_p13_second",
        invoice_id: "in_qa_p13_second",
        kind: "initial_paid",
        restart: false,
      },
    });
  });

  it("a refused paid renewal records the same alert", async () => {
    const c = capture();
    await alertAfterBillingApply({ ...base, p_kind: "renewal_paid" }, "refused", c.drain, c.record, notHeld);
    expect(c.record).toHaveBeenCalledTimes(1);
    expect(c.record.mock.calls[0][0]).toMatchObject({ details: { kind: "renewal_paid" } });
  });

  it("a refused paid restart records the same alert, marked as a restart", async () => {
    const c = capture();
    await alertAfterBillingApply({ ...base, p_restart: "7e6d5c4b-3a2f-4e1d-9c8b-7a6f5e4d3c2b" }, "refused", c.drain, c.record, notHeld);
    expect(c.record).toHaveBeenCalledTimes(1);
    expect(c.record.mock.calls[0][0]).toMatchObject({ details: { restart: true } });
  });

  it("the alert carries Stripe and attempt ids only, never the buyer's user id, customer or plan", async () => {
    const c = capture();
    await alertAfterBillingApply(base, "refused", c.drain, c.record, notHeld);
    const text = JSON.stringify(c.record.mock.calls[0][0]);
    for (const value of [base.p_user, base.p_customer, base.p_plan]) expect(text).not.toContain(`"${value}"`);
  });

  it("an alert that could not be stored fails the delivery, so Stripe retries the refused invoice", async () => {
    const c = capture(false);
    await expect(alertAfterBillingApply(base, "refused", c.drain, c.record, notHeld)).rejects.toThrow("billing_alert_unavailable");
  });

  it("a refused failed renewal took no money but is recorded nowhere, so it leaves its own alert, durably", async () => {
    const c = capture();
    await alertAfterBillingApply({ ...base, p_kind: "renewal_failed" }, "refused", c.drain, c.record, notHeld);
    expect(c.record).toHaveBeenCalledTimes(1);
    expect(c.record.mock.calls[0][0]).toEqual({
      event: "failed_renewal_refused_for_operator",
      stripeEventId: "evt_qa_p13",
      details: { attempt_id: ATTEMPT, subscription_id: "sub_qa_p13_second", invoice_id: "in_qa_p13_second" },
    });
    const unstored = capture(false);
    await expect(alertAfterBillingApply({ ...base, p_kind: "renewal_failed" }, "refused", unstored.drain, unstored.record, notHeld))
      .rejects.toThrow("billing_alert_unavailable");
  });

  it("CONTROL: accepted outcomes record no refusal alert", async () => {
    const c = capture();
    for (const r of ["provisioned", "bound_existing", "already_provisioned", "duplicate", "retry_after_initial"]) {
      await alertAfterBillingApply(base, r, c.drain, c.record, notHeld);
    }
    await alertAfterBillingApply({ ...base, p_kind: "renewal_paid" }, "recorded", c.drain, c.record, notHeld);
    expect(c.record).not.toHaveBeenCalled();
  });
});
