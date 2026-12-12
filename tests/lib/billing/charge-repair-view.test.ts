import { describe, expect, it } from "vitest";
import { chargeRepairNoticeFrom, toReviewAlertView, type ReviewAlertRow } from "@/lib/billing/payment-manual-review";

// HON-196: which alerts offer "Record as paid", and the fixed sentences the manual-review page shows after one.
const ATTEMPT = "33333333-3333-4333-8333-333333333333";
const alert = (over: Partial<ReviewAlertRow> = {}): ReviewAlertRow => ({
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  created_at: "2026-12-01T00:00:00Z",
  severity: "critical",
  event: "payment_intent_succeeded_local_terminal_mismatch",
  message: "m",
  studio_id: "11111111-1111-4111-8111-111111111111",
  client_id: null,
  appointment_id: null,
  stripe_payment_intent_id: "pi_test_1",
  route: null,
  safe_details: { attempt_id: ATTEMPT, local_status: "failed" },
  ...over,
});

describe("toReviewAlertView: repairableAttemptId", () => {
  it("a success on a FAILED row offers the repair, for that attempt", () => {
    expect(toReviewAlertView(alert()).repairableAttemptId).toBe(ATTEMPT);
  });
  it.each([
    ["a cancelled row (settled elsewhere: refund, never repair)", { safe_details: { attempt_id: ATTEMPT, local_status: "cancelled" } }],
    ["a blocked row", { safe_details: { attempt_id: ATTEMPT, local_status: "blocked" } }],
    ["another event", { event: "payment_intent_succeeded_settled_externally_conflict" }],
    ["no attempt id", { safe_details: { local_status: "failed" } }],
    ["an attempt id that is not a uuid", { safe_details: { attempt_id: "x", local_status: "failed" } }],
  ])("%s offers nothing", (_l, over) => {
    expect(toReviewAlertView(alert(over as Partial<ReviewAlertRow>)).repairableAttemptId).toBeNull();
  });
});

describe("chargeRepairNoticeFrom", () => {
  it.each([
    ["repaired", /Recorded as paid/],
    ["repaired_no_receipt", /no receipt was sent/],
    ["repaired_alert_open", /alert is still open/],
    ["repaired_no_receipt_alert_open", /no receipt was sent and the alert is still open/],
    ["repaired_receipt_uncertain", /not known whether the receipt reached the client/],
    ["repaired_receipt_uncertain_alert_open", /not known whether the receipt reached the client[\s\S]*alert is still open/],
    ["already_repaired", /already recorded as paid/],
    ["billed_after_failure", /billed after this charge failed/],
    ["stripe_disputed", /disputed/],
    ["collected_elsewhere", /collected another way/],
    ["exceeds_balance", /more than the visit's balance/],
    ["stripe_not_paid", /Stripe does not show/],
    ["stripe_refunded", /refunded/],
    ["identity_mismatch", /does not match/],
    ["not_failed", /no longer failed/],
    ["stripe_unreadable", /could not be read/],
    ["not_found", /not found/],
    ["invalid_input", /reason/],
    ["refused", /refused/],
  ])("%s has its fixed sentence", (code, text) => {
    expect(chargeRepairNoticeFrom(code)?.text).toMatch(text);
  });
  it.each(["repaired_receipt_uncertain", "repaired_receipt_uncertain_alert_open"])("%s never tells the operator to send a receipt", (code) => {
    const text = chargeRepairNoticeFrom(code)?.text ?? "";
    expect(text).toMatch(/Do not send another/);
    expect(text).not.toMatch(/Send the client a receipt/);
  });
  it("anything else shows nothing and is never echoed", () => {
    for (const raw of [undefined, "", "nope", "<b>x</b>", "__proto__", "constructor"]) expect(chargeRepairNoticeFrom(raw)).toBeNull();
    expect(chargeRepairNoticeFrom(["repaired", "x"])?.code).toBe("repaired");
  });
});
