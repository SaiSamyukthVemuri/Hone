import { refundDisplayState } from "@/lib/billing/refund-display-state";
import { REFUND_PENDING_LABEL } from "@/lib/billing/visit-money";
import type { PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import type { SessionPaymentExistingAttemptSummary } from "@/lib/billing/session-payment-types";

const CENTS_PER_DOLLAR = 100;

export function formatCadFromCents(cents: number | null | undefined): string {
  if (cents == null) return "";
  return `$${(cents / CENTS_PER_DOLLAR).toFixed(2)}`;
}

export function maskReceiptEmail(email: string | null | undefined): string {
  const e = (email ?? "").trim();
  if (!e) return "";
  const at = e.lastIndexOf("@");
  if (at <= 0 || at === e.length - 1) return "";
  const local = e.slice(0, at);
  const domain = e.slice(at + 1);
  if (!domain.includes(".") || /\s/.test(e)) return "";
  const bullets = "•".repeat(Math.max(local.length - 1, 3));
  return `${local[0]}${bullets}@${domain}`;
}

export type ReceiptLine =
  | { kind: "sent"; masked: string | null }
  | { kind: "failed" }
  | { kind: "sending" }
  | { kind: "none" };

export function deriveReceiptLine(
  attempt: Pick<
    SessionPaymentExistingAttemptSummary,
    "receiptStatus" | "receiptEmailTo"
  >,
): ReceiptLine {
  switch (attempt.receiptStatus) {
    case "sent": {
      const masked = maskReceiptEmail(attempt.receiptEmailTo);
      return { kind: "sent", masked: masked || null };
    }
    case "failed":
      return { kind: "failed" };
    case "sending":
      return { kind: "sending" };
    case null:
    default:
      return { kind: "none" };
  }
}

export function humanChargeFailure(
  failureCode: string | null | undefined,
): string {
  const code = (failureCode ?? "").toLowerCase();
  if (
    code.includes("expired_card") ||
    code === "expired" ||
    code.includes("card_expired")
  ) {
    return "The card has expired. Ask the client to update their card, then try again.";
  }
  if (code.includes("insufficient_funds")) {
    return "The card was declined for insufficient funds. Try again or use another payment method.";
  }
  if (
    code.includes("decline") ||
    code.includes("do_not_honor") ||
    code.includes("card_not_supported")
  ) {
    return "The card was declined. Try again or use another payment method.";
  }
  return "The payment could not be completed. Try again or use another payment method.";
}

export type PaymentSummaryKind =
  | "not_charged"
  | "ready"
  | "processing"
  | "paid"
  | "paid_receipt_failed"
  | "refunded"
  | "refund_pending"
  | "refund_review"
  | "refund_action"
  | "failed";

export type PaymentSummary = {
  kind: PaymentSummaryKind;
  headline: string;
  tone: "paid" | "ready" | "neutral" | "processing" | "issue";
  amountCents: number | null;
  currency: PaymentCurrency | null;
};

export const REFUND_REVIEW_HEADING = "Refund needs review";
export const REFUND_ACTION_HEADING = "Refund needs action at Stripe";

export function derivePaymentSummary(
  attempt: SessionPaymentExistingAttemptSummary | null,
): PaymentSummary {
  if (!attempt) {
    return { kind: "not_charged", headline: "Not charged", tone: "neutral", amountCents: null, currency: null };
  }
  const amountCents = attempt.amountCents;
  const currency = attempt.currency;
  if (attempt.status === "succeeded") {
    const refund = refundDisplayState({
      chargeStatus: attempt.status,
      amountCents: attempt.amountCents,
      refundStatus: attempt.refundStatus,
      refundAmountCents: attempt.refundAmountCents,
      providerRefundStatus: attempt.stripeRefundStatus,
      stripeRefundId: attempt.stripeRefundId,
      cumulativeFullRefundVerified: attempt.cumulativeFullRefundVerified,
    });
    if (refund.kind === "refunded") {
      const partial = typeof refund.remainingRefundableCents === "number" && refund.remainingRefundableCents > 0;
      if (partial && typeof attempt.refundAmountCents === "number") {
        return { kind: "refunded", headline: "Partly refunded", tone: "neutral", amountCents: attempt.refundAmountCents, currency };
      }
      return { kind: "refunded", headline: "Refunded", tone: "neutral", amountCents, currency };
    }
    if (refund.kind === "pending") {
      return { kind: "refund_pending", headline: REFUND_PENDING_LABEL, tone: "processing", amountCents, currency };
    }
    if (refund.kind === "needs_action") {
      return { kind: "refund_action", headline: REFUND_ACTION_HEADING, tone: "issue", amountCents, currency };
    }
    if (refund.kind === "unclear" || refund.kind === "needs_review") {
      return { kind: "refund_review", headline: REFUND_REVIEW_HEADING, tone: "issue", amountCents, currency };
    }
    if (attempt.receiptStatus === "failed") {
      return { kind: "paid_receipt_failed", headline: "Paid", tone: "paid", amountCents, currency };
    }
    return { kind: "paid", headline: "Paid", tone: "paid", amountCents, currency };
  }
  if (attempt.status === "pending_stripe") {
    return { kind: "processing", headline: "Payment processing", tone: "processing", amountCents, currency };
  }
  if (attempt.status === "ready") {
    return { kind: "ready", headline: "Ready to charge", tone: "ready", amountCents, currency };
  }
  if (attempt.status === "failed") {
    return { kind: "failed", headline: "Charge was not completed", tone: "issue", amountCents, currency };
  }
  return { kind: "not_charged", headline: "Not charged", tone: "neutral", amountCents, currency };
}

// Security: these raw identifiers must not appear in the practitioner view.
export function technicalRowsForAttempt(
  attempt: SessionPaymentExistingAttemptSummary,
): Array<{ label: string; value: string | null }> {
  return [
    { label: "Attempt ID", value: attempt.id },
    { label: "PaymentIntent", value: attempt.stripePaymentIntentId },
    { label: "Charge", value: attempt.stripeChargeId },
    { label: "Refund", value: attempt.stripeRefundId },
    { label: "Failure code", value: attempt.failureCode },
    { label: "Failure detail", value: attempt.failureMessageSafe },
    { label: "Refund failure code", value: attempt.refundFailureCode },
    { label: "Refund failure detail", value: attempt.refundFailureMessageSafe },
    { label: "Receipt to", value: attempt.receiptEmailTo },
    { label: "Receipt failure code", value: attempt.receiptFailureCode },
  ];
}
