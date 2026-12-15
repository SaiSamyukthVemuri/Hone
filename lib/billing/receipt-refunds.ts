import { formatReceiptAmount, type ReceiptDocument } from "@/lib/billing/receipt-document";
import { refundDisplayState } from "@/lib/billing/refund-display-state";

export type CardReceiptRefundEvidence = {
  amount_cents: number;
  currency: string;
  refund_status: string | null;
  refund_amount_cents: number | null;
  stripe_refund_status: string | null;
  stripe_refund_id: string | null;
  stripe_charge_refund_event_id: string | null;
};

export type ReceiptRefundRow = {
  id: string;
  currency: string;
  amount_cents: number;
  status: string;
};

export function withRecordedCardRefunds(
  document: ReceiptDocument,
  charge: CardReceiptRefundEvidence,
  refunds: readonly ReceiptRefundRow[],
  underReview: boolean,
): ReceiptDocument {
  const { amount_cents: amount, currency } = charge;
  const verified = refundDisplayState({
    chargeStatus: "succeeded",
    amountCents: amount,
    refundStatus: charge.refund_status,
    refundAmountCents: charge.refund_amount_cents,
    providerRefundStatus: charge.stripe_refund_status,
    stripeRefundId: charge.stripe_refund_id,
    cumulativeFullRefundVerified: Boolean(charge.stripe_charge_refund_event_id),
  });
  let pending = underReview || !["not_refunded", "failed", "refunded"].includes(verified.kind);
  let itemised = 0;
  const seen = new Set<string>();
  for (const refund of refunds) {
    if (seen.has(refund.id) || refund.status === "failed") continue;
    seen.add(refund.id);
    if (refund.currency !== currency || !Number.isSafeInteger(refund.amount_cents) || refund.amount_cents <= 0) {
      pending = true;
      continue;
    }
    if (refund.status === "succeeded") itemised += refund.amount_cents;
    else pending = true;
  }
  // Constraint: Cumulative and itemised evidence can describe the same refunds.
  const cumulative = verified.kind === "refunded" && verified.remainingRefundableCents !== null
    ? amount - verified.remainingRefundableCents
    : 0;
  const returned = Math.max(cumulative, itemised);
  if (!Number.isSafeInteger(returned) || returned > amount) pending = true;
  if (returned === 0 && !pending) return document;

  const detailRows = document.detailRows.map((row) => row.label === "Amount" ? { ...row, label: "Original card payment" } : row);
  if (returned > 0 && returned <= amount) {
    detailRows.push({ label: "Confirmed refunds", value: formatReceiptAmount(returned, currency), monospace: false });
  }
  detailRows.push({
    label: pending ? "Refund status" : "Net payment",
    value: pending ? "Refund information is pending or under review." : formatReceiptAmount(amount - returned, currency),
    monospace: false,
  });
  return { ...document, detailRows };
}
