import { describe, expect, it } from "vitest";
import { refundDisplayState } from "@/lib/billing/refund-display-state";
import { deriveAppointmentPaymentState } from "@/lib/billing/appointment-payment-state";
const CHARGE = 5000;
const ours = [null, "pending_stripe", "succeeded", "failed"] as const;
const provider = [null, "pending", "requires_action", "succeeded", "failed", "canceled"] as const;
const amounts = [null, 0, 2000, CHARGE, CHARGE + 1] as const;
const verified = [false, true] as const;
type Case = {
  refundStatus: (typeof ours)[number];
  providerRefundStatus: (typeof provider)[number];
  refundAmountCents: (typeof amounts)[number];
  cumulativeFullRefundVerified: boolean;
};
function bothViews(c: Case) {
  const row = deriveAppointmentPaymentState(true, [
    { status: "succeeded", refund_status: c.refundStatus, amount_cents: CHARGE, refund_amount_cents: c.refundAmountCents },
  ]);
  const panel = refundDisplayState({
    chargeStatus: "succeeded",
    amountCents: CHARGE,
    refundStatus: c.refundStatus,
    refundAmountCents: c.refundAmountCents,
    providerRefundStatus: c.providerRefundStatus,
    stripeRefundId: c.providerRefundStatus === null ? null : "re_1",
    cumulativeFullRefundVerified: c.cumulativeFullRefundVerified,
  });
  return { row, panel };
}
const cases: Case[] = [];
for (const refundStatus of ours)
  for (const providerRefundStatus of provider)
    for (const refundAmountCents of amounts)
      for (const cumulativeFullRefundVerified of verified)
        cases.push({ refundStatus, providerRefundStatus, refundAmountCents, cumulativeFullRefundVerified });
const label = (c: Case) =>
  `ours=${c.refundStatus} provider=${c.providerRefundStatus} refunded=${c.refundAmountCents} verified=${c.cumulativeFullRefundVerified}`;
const settled = (c: Case) => c.providerRefundStatus === null || c.providerRefundStatus === "succeeded";
describe("the appointment's payment state and the refund panel agree on whether the money went back", () => {
  it("the sweep covers every combination", () => {
    expect(cases).toHaveLength(ours.length * provider.length * amounts.length * verified.length);
  });
  it("when the panel says nothing is left to refund, the appointment reads refunded_full", () => {
    const wrong = cases
      .map((c) => ({ c, ...bothViews(c) }))
      .filter(({ panel }) => panel.kind === "refunded" && panel.remainingRefundableCents === 0)
      .filter(({ row }) => row !== "refunded_full")
      .map(({ c, row }) => `${label(c)}: row=${row}`);
    expect(wrong, wrong.slice(0, 12).join("\n")).toEqual([]);
  });
  it("when the panel shows money still refundable after a refund, the appointment reads a partial refund", () => {
    const wrong = cases
      .map((c) => ({ c, ...bothViews(c) }))
      .filter(({ panel }) => panel.kind === "refunded" && (panel.remainingRefundableCents ?? 0) > 0)
      .filter(({ row }) => row !== "refunded")
      .map(({ c, row }) => `${label(c)}: row=${row}`);
    expect(wrong, wrong.slice(0, 12).join("\n")).toEqual([]);
  });
  it("once the provider has settled, a valid full refund reads refunded_full on the row and nothing refundable on the panel", () => {
    const wrong = cases
      .filter((c) => settled(c) && c.refundStatus === "succeeded" && c.refundAmountCents === CHARGE)
      .map((c) => ({ c, ...bothViews(c) }))
      .filter(({ row, panel }) => row !== "refunded_full" || panel.kind !== "refunded" || panel.remainingRefundableCents !== 0)
      .map(({ c, row, panel }) => `${label(c)}: row=${row} panel=${panel.kind}/${panel.remainingRefundableCents}`);
    expect(wrong, wrong.slice(0, 12).join("\n")).toEqual([]);
  });
  it("an unsuccessful or missing refund never reads as refunded on the row", () => {
    const wrong = cases
      .filter((c) => c.refundStatus !== "succeeded")
      .map((c) => ({ c, ...bothViews(c) }))
      .filter(({ row }) => row !== "paid")
      .map(({ c, row }) => `${label(c)}: row=${row}`);
    expect(wrong, wrong.slice(0, 12).join("\n")).toEqual([]);
  });
  it("a verified cumulative full refund reads fully refunded on both, even while the provider still reports a pending refund", () => {
    const { row, panel } = bothViews({
      refundStatus: "succeeded",
      providerRefundStatus: "pending",
      refundAmountCents: CHARGE,
      cumulativeFullRefundVerified: true,
    });
    expect(row).toBe("refunded_full");
    expect(panel).toEqual({ kind: "refunded", remainingRefundableCents: 0, mayStartRefund: false });
  });
  it("the row follows the 0187 SQL law (refunded >= charged); the panel waits while the provider's refund is still in flight", () => {
    const { row, panel } = bothViews({
      refundStatus: "succeeded",
      providerRefundStatus: "pending",
      refundAmountCents: CHARGE,
      cumulativeFullRefundVerified: false,
    });
    expect(row).toBe("refunded_full");
    expect(panel.kind).toBe("pending");
    expect(panel.mayStartRefund).toBe(false);
  });
});
