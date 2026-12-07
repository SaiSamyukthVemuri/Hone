import { refundDisplayState } from "@/lib/billing/refund-display-state";

export type CollectedMoneyRow = {
  chargeReason: string | null;
  status: string | null;
  amountCents: number | null;
  currency: string | null;
  refundStatus: string | null;
  refundAmountCents: number | null;
  providerRefundStatus: string | null;
  stripeRefundId: string | null;
  cumulativeFullRefundVerified: boolean;
  stripeLivemode: boolean | null;
};

export type CollectedLine = {
  collectedCents: number;
  refundedCents: number;
  unresolved: { count: number; cents: number };
  otherCurrency: { count: number };
  excluded: number;
};

export type CollectedMoneyLines = {
  sessionPayments: CollectedLine;
  cancellationNoShowFees: CollectedLine;
  partialRefundsSupported: false;
};

const FEE_REASONS = new Set(["no_show_fee", "late_cancellation_fee"]);

function emptyLine(): CollectedLine {
  return { collectedCents: 0, refundedCents: 0, unresolved: { count: 0, cents: 0 }, otherCurrency: { count: 0 }, excluded: 0 };
}

function add(line: CollectedLine, row: CollectedMoneyRow, studioCurrency: string): void {
  if (row.status !== "succeeded" || row.stripeLivemode !== true) {
    line.excluded += 1;
    return;
  }
  const amount = row.amountCents;
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 0) {
    line.unresolved.count += 1;
    return;
  }
  if (!row.currency || row.currency.toLowerCase() !== studioCurrency.toLowerCase()) {
    line.otherCurrency.count += 1;
    return;
  }
  const refund = refundDisplayState({
    chargeStatus: row.status,
    amountCents: amount,
    refundStatus: row.refundStatus,
    refundAmountCents: row.refundAmountCents,
    providerRefundStatus: row.providerRefundStatus,
    stripeRefundId: row.stripeRefundId,
    cumulativeFullRefundVerified: row.cumulativeFullRefundVerified === true,
  });
  if (refund.kind === "not_refunded" || refund.kind === "failed") {
    line.collectedCents += amount;
    return;
  }
  if (refund.kind === "refunded") {
    if (refund.remainingRefundableCents === 0) {
      line.refundedCents += amount;
    } else {
      line.unresolved.count += 1;
      line.unresolved.cents += amount;
    }
    return;
  }
  line.unresolved.count += 1;
  line.unresolved.cents += amount;
}

export function collectedMoneyLines(rows: readonly CollectedMoneyRow[], studioCurrency: string): CollectedMoneyLines {
  const sessionPayments = emptyLine();
  const fees = emptyLine();
  for (const row of rows) {
    if (row.chargeReason === "session_payment") add(sessionPayments, row, studioCurrency);
    else if (row.chargeReason !== null && FEE_REASONS.has(row.chargeReason)) add(fees, row, studioCurrency);
    // Any other reason is not counted anywhere: an unknown reason must never become revenue.
  }
  return { sessionPayments, cancellationNoShowFees: fees, partialRefundsSupported: false };
}
