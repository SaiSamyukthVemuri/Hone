import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
vi.mock("@/components/checkout-button", async () => {
  const { createElement: ce } = await import("react");
  return { CheckoutButton: ({ label }: { label?: string }) => ce("button", null, label ?? "Checkout") };
});
import { billedVisitPaymentState, deriveAppointmentPaymentState } from "@/lib/billing/appointment-payment-state";
import { derivePaymentSummary, type PaymentSummary } from "@/lib/payments/payment-summary-presenter";
import type { SessionPaymentExistingAttemptSummary } from "@/lib/billing/session-payment-types";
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
function cardAttempt(c: Case): SessionPaymentExistingAttemptSummary {
  return {
    id: "att_test", status: "succeeded", amountCents: CHARGE, currency: "cad", createdAt: "2026-07-12T19:03:00Z",
    stripePaymentIntentId: "pi_test", stripeChargeId: "ch_test", chargedAt: "2026-07-12T19:03:00Z",
    failedAt: null, failureCode: null, failureMessageSafe: null,
    receiptStatus: null, receiptSentAt: null, receiptEmailTo: null, receiptFailureCode: null, receiptFailureMessageSafe: null,
    refundStatus: c.refundStatus, stripeRefundStatus: c.providerRefundStatus, refundAmountCents: c.refundAmountCents,
    refundedAt: null, stripeRefundId: c.providerRefundStatus === null ? null : "re_1",
    cumulativeFullRefundVerified: c.cumulativeFullRefundVerified, refundFailureCode: null, refundFailureMessageSafe: null,
  };
}
function bothViews(c: Case) {
  const row = deriveAppointmentPaymentState(true, [
    {
      status: "succeeded",
      refund_status: c.refundStatus,
      amount_cents: CHARGE,
      refund_amount_cents: c.refundAmountCents,
      stripe_refund_status: c.providerRefundStatus,
      stripe_refund_id: c.providerRefundStatus === null ? null : "re_1",
      cumulative_full_refund_verified: c.cumulativeFullRefundVerified,
    },
  ]);
  const card = derivePaymentSummary(cardAttempt(c));
  return { row, card };
}
function billedRow(c: Case, reviewOpen = false): string {
  return billedVisitPaymentState(
    { totalCents: CHARGE, currency: "cad", externals: [], refunds: [], reviewOpen },
    [
      {
        status: "succeeded",
        currency: "cad",
        refund_status: c.refundStatus,
        amount_cents: CHARGE,
        refund_amount_cents: c.refundAmountCents,
        stripe_refund_status: c.providerRefundStatus,
        stripe_refund_id: c.providerRefundStatus === null ? null : "re_1",
        cumulative_full_refund_verified: c.cumulativeFullRefundVerified,
      },
    ],
  );
}
const UNSETTLED_REFUND_ROW = ["refund_pending", "refund_action", "refund_needs_review"];
// One row state per card answer: a different refund answer is a disagreement.
function rowFor(card: PaymentSummary): string {
  switch (card.kind) {
    case "paid":
    case "paid_receipt_failed":
      return "paid";
    case "refunded":
      return card.headline === "Refunded" ? "refunded_full" : "refunded";
    case "refund_pending":
      return "refund_pending";
    case "refund_action":
      return "refund_action";
    case "refund_review":
      return "refund_needs_review";
    default:
      return `no row state for card ${card.kind}`;
  }
}
const { renderToStaticMarkup } = await import("react-dom/server");
const { createElement } = await import("react");
const { AppointmentCheckoutCell } = await import("@/components/appointment-checkout-cell");
function rowText(paymentState: string): string {
  const html = renderToStaticMarkup(
    createElement(AppointmentCheckoutCell, { appointmentId: "appt_test", status: "completed", paymentState } as never) as ReactNode,
  );
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}
const cases: Case[] = [];
for (const refundStatus of ours)
  for (const providerRefundStatus of provider)
    for (const refundAmountCents of amounts)
      for (const cumulativeFullRefundVerified of verified)
        cases.push({ refundStatus, providerRefundStatus, refundAmountCents, cumulativeFullRefundVerified });
const label = (c: Case) =>
  `ours=${c.refundStatus} provider=${c.providerRefundStatus} refunded=${c.refundAmountCents} verified=${c.cumulativeFullRefundVerified}`;
const inFlight = (c: Case) =>
  !c.cumulativeFullRefundVerified &&
  (c.refundStatus === "pending_stripe" || (c.refundStatus === "succeeded" && c.providerRefundStatus === "pending"));
describe("the appointment row and the payment card follow one refund rule", () => {
  it("the sweep covers every combination", () => {
    expect(cases).toHaveLength(240);
  });
  it("the row reads the same refund state as the payment card in every one of the 240 cases", () => {
    const wrong = cases
      .map((c) => ({ c, ...bothViews(c) }))
      .filter(({ row, card }) => row !== rowFor(card))
      .map(({ c, row, card }) => `${label(c)}: row=${row} card=${card.kind}/${card.headline}`);
    expect(wrong, wrong.slice(0, 12).join("\n")).toEqual([]);
  });
  it("while a refund is in flight both surfaces say Refund pending, never refunded", () => {
    const flying = cases.filter((c) => inFlight(c) && (c.providerRefundStatus === null || c.providerRefundStatus === "pending"));
    expect(flying.length).toBeGreaterThan(0);
    const wrong = flying
      .map((c) => ({ c, ...bothViews(c) }))
      .filter(({ row, card }) => row !== "refund_pending" || card.kind !== "refund_pending" || card.headline !== "Refund pending")
      .map(({ c, row, card }) => `${label(c)}: row=${row} card=${card.kind}/${card.headline}`);
    expect(wrong, wrong.slice(0, 12).join("\n")).toEqual([]);
  });
  it("no case reads refunded on either surface unless Stripe has reported the refund succeeded", () => {
    const stripeConfirmed = (c: Case) =>
      c.cumulativeFullRefundVerified || (c.refundStatus === "succeeded" && (c.providerRefundStatus === null || c.providerRefundStatus === "succeeded"));
    const wrong = cases
      .filter((c) => !stripeConfirmed(c))
      .map((c) => ({ c, ...bothViews(c) }))
      .filter(({ row, card }) => row === "refunded" || row === "refunded_full" || card.kind === "refunded")
      .map(({ c, row, card }) => `${label(c)}: row=${row} card=${card.kind}`);
    expect(wrong, wrong.slice(0, 12).join("\n")).toEqual([]);
  });
  it("a full refund still in flight at Stripe reads Refund pending on both", () => {
    const { row, card } = bothViews({
      refundStatus: "succeeded",
      providerRefundStatus: "pending",
      refundAmountCents: CHARGE,
      cumulativeFullRefundVerified: false,
    });
    expect(row).toBe("refund_pending");
    expect(card).toMatchObject({ kind: "refund_pending", headline: "Refund pending" });
  });
  it("once Stripe confirms the full refund, both read Refunded", () => {
    for (const c of [
      { refundStatus: "succeeded", providerRefundStatus: "succeeded", refundAmountCents: CHARGE, cumulativeFullRefundVerified: false },
      { refundStatus: "succeeded", providerRefundStatus: "pending", refundAmountCents: CHARGE, cumulativeFullRefundVerified: true },
    ] as const) {
      const { row, card } = bothViews(c);
      expect(row, label(c)).toBe("refunded_full");
      expect(card, label(c)).toMatchObject({ kind: "refunded", headline: "Refunded" });
    }
  });
  it("a refund Stripe reports as failed or canceled reads Refund needs review on both, never Refund pending", () => {
    // A charge Stripe has already confirmed fully refunded stays Refunded on both.
    const chargeConfirmedFull = (c: Case) =>
      c.cumulativeFullRefundVerified && c.refundStatus === "succeeded" && c.refundAmountCents === CHARGE;
    const finished = cases.filter(
      (c) => (c.providerRefundStatus === "failed" || c.providerRefundStatus === "canceled") && !chargeConfirmedFull(c),
    );
    expect(finished).toHaveLength(78);
    const wrong = finished
      .map((c) => ({ c, ...bothViews(c) }))
      .filter(({ row, card }) => row !== "refund_needs_review" || card.headline !== "Refund needs review")
      .map(({ c, row, card }) => `${label(c)}: row=${row} card=${card.kind}/${card.headline}`);
    expect(wrong, wrong.slice(0, 12).join("\n")).toEqual([]);
  });
  it("the row shows the card's own words for every refund that is not settled", () => {
    for (const c of [
      { refundStatus: "failed", providerRefundStatus: "failed", refundAmountCents: null, cumulativeFullRefundVerified: false },
      { refundStatus: null, providerRefundStatus: "canceled", refundAmountCents: null, cumulativeFullRefundVerified: false },
      { refundStatus: "pending_stripe", providerRefundStatus: "succeeded", refundAmountCents: CHARGE, cumulativeFullRefundVerified: false },
      { refundStatus: "pending_stripe", providerRefundStatus: "requires_action", refundAmountCents: CHARGE, cumulativeFullRefundVerified: false },
      { refundStatus: "pending_stripe", providerRefundStatus: "pending", refundAmountCents: CHARGE, cumulativeFullRefundVerified: false },
    ] as const) {
      const { row, card } = bothViews(c);
      expect(rowText(row), label(c)).toBe(card.headline);
    }
  });
  describe("a billed visit's row follows the same refund rule", () => {
    it("shows the card's unsettled refund answer in every one of the 240 cases, and no refund answer otherwise", () => {
      const wrong = cases
        .map((c) => ({ c, row: billedRow(c), card: bothViews(c).card }))
        .filter(({ row, card }) => {
          const expected = rowFor(card);
          return UNSETTLED_REFUND_ROW.includes(expected) ? row !== expected : UNSETTLED_REFUND_ROW.includes(row);
        })
        .map(({ c, row, card }) => `${label(c)}: billed row=${row} card=${card.kind}/${card.headline}`);
      expect(wrong, wrong.slice(0, 12).join("\n")).toEqual([]);
    });
    it("a refund Stripe reports as failed or canceled reads Refund needs review, never Paid", () => {
      for (const providerRefundStatus of ["failed", "canceled"] as const) {
        const c = { refundStatus: "failed", providerRefundStatus, refundAmountCents: null, cumulativeFullRefundVerified: false } as const;
        expect(billedRow(c), label(c)).toBe("refund_needs_review");
        expect(rowText(billedRow(c)), label(c)).toBe("Refund needs review");
      }
    });
    it("reads Refund pending only while the refund is in flight", () => {
      const pending = cases.filter((c) => billedRow(c) === "refund_pending");
      expect(pending.length).toBeGreaterThan(0);
      expect(pending.filter((c) => bothViews(c).card.kind !== "refund_pending").map(label)).toEqual([]);
    });
    it("an open owner-confirm review keeps its own meaning", () => {
      const c = { refundStatus: "failed", providerRefundStatus: "failed", refundAmountCents: null, cumulativeFullRefundVerified: false } as const;
      expect(billedRow(c, true)).toBe("refund_review");
      expect(billedRow({ ...c, providerRefundStatus: null, refundStatus: null }, true)).toBe("refund_review");
    });
  });
});
