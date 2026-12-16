import {
  formatReceiptAmount,
  formatReceiptTimestamp,
  type ExternallyCollectedMethod,
  type ReceiptDetailRow,
  type ReceiptDocument,
} from "@/lib/billing/receipt-document";
import { interimReceiptNumber, withReceiptNumber } from "@/lib/billing/receipt-number";
import { receiptTaxLineRows } from "@/lib/billing/receipt-tax-rows";
import { SETTLEMENT_ACTION_LABEL } from "@/lib/billing/settlement-types";

export type RecordedPaymentSource = "settlement" | "visit_external_payment";
export type RecordedPaymentReference = { source: RecordedPaymentSource; id: string };
export type RecordedReceiptMethod = ExternallyCollectedMethod | "waived";

export type RecordedPaymentSummary = RecordedPaymentReference & {
  appointmentId: string;
  method: RecordedReceiptMethod;
  amountCents: number;
  currency: "cad" | "usd";
  recordedAt: string;
  confirmedAt: string | null;
};

export type RecordedPaymentTax = {
  registration?: string | null;
  subtotalCents: number;
  taxCents: number;
  taxDate: string;
  lines: ReadonlyArray<{ label: string; rateMilliPct: number; taxCents: number }>;
};

export type RecordedPaymentDetails = RecordedPaymentSummary & {
  serviceName?: string | null;
  tax: RecordedPaymentTax | null;
  visitBill: { id: string; totalCents: number } | null;
  refunds: ReadonlyArray<{
    id: string;
    amountCents: number;
    reversedTaxCents: number | null;
    confirmedAt: string;
  }>;
  refundedCents: number;
  netCents: number;
};

export type RecordedPaymentIdentity = {
  studioName: string;
  studioContactEmail: string | null;
  clientName: string;
  documentClientName: string | null;
};

// Constraint: the studio-recorded copy is a draft for owner receipts only.
export function buildRecordedPaymentReceiptDocument(
  payment: RecordedPaymentDetails,
  identity: RecordedPaymentIdentity,
): ReceiptDocument {
  const document = payment.method === "waived" ? waiverDocument(payment, identity) : paymentDocument(payment, identity);
  return withReceiptNumber(document, interimReceiptNumber(payment.source, payment.id), payment.serviceName);
}

// Constraint: a waiver is not a sale, so it totals $0.00 and carries no tax.
function waiverDocument(payment: RecordedPaymentDetails, identity: RecordedPaymentIdentity): ReceiptDocument {
  const studio = identity.studioName.trim() || "Your studio";
  const client = identity.clientName.trim() || "there";
  const documentClient = identity.documentClientName?.replace(/\s+/g, " ").trim();
  const contactEmail = identity.studioContactEmail?.trim();
  const money = (cents: number) => formatReceiptAmount(cents, payment.currency);
  const date = new Date(payment.recordedAt);
  const row = (label: string, value: string): ReceiptDetailRow => ({ label, value, monospace: false });
  const detailRows = [row("Studio", studio)];
  if (documentClient) detailRows.push(row("Client", documentClient));
  detailRows.push(
    row("Fee", money(payment.amountCents)),
    row("Waived", money(payment.amountCents)),
    row("Total paid", money(0)),
    row("Payment method", "Waived, no payment taken"),
    row("Date", formatReceiptTimestamp(date)),
  );
  return {
    subject: `Fee waiver receipt from ${studio}`,
    headline: "Fee waiver receipt",
    greeting: `Hi ${client},`,
    lead: `${studio} waived ${money(payment.amountCents)}. Nothing was charged.`,
    detailRows,
    contact: contactEmail ? { studioName: studio, email: contactEmail, line: `Questions? Contact ${studio} at ${contactEmail}.` } : null,
    taxDisclaimer: "No tax applies to a waived fee.",
    supportLine: contactEmail ? "" : `Contact ${studio} with questions about this waiver.`,
    platformNote: null,
    footer: `${studio} via Hone`,
    studioDisplayName: studio,
    pdfHeading: "Fee waiver receipt",
    pdfFooter: "Powered by Hone",
    issuedAt: date,
    pdfTitle: "Fee waiver receipt",
    pdfFileName: `fee-waiver-receipt-${date.toISOString().slice(0, 10)}.pdf`,
  };
}

function paymentDocument(payment: RecordedPaymentDetails, identity: RecordedPaymentIdentity): ReceiptDocument {
  const studio = identity.studioName.trim() || "Your studio";
  const client = identity.clientName.trim() || "there";
  const documentClient = identity.documentClientName?.replace(/\s+/g, " ").trim();
  const contactEmail = identity.studioContactEmail?.trim();
  const received = formatReceiptAmount(payment.amountCents, payment.currency);
  const date = new Date(payment.confirmedAt ?? payment.recordedAt);
  const row = (label: string, value: string): ReceiptDetailRow => ({ label, value, monospace: false });
  const money = (cents: number) => formatReceiptAmount(cents, payment.currency);
  const detailRows = [row("Studio", studio)];
  if (documentClient) detailRows.push(row("Client", documentClient));
  detailRows.push(
    row("Amount recorded", received),
    row("Payment method", SETTLEMENT_ACTION_LABEL[payment.method]),
    row("Recorded", formatReceiptTimestamp(new Date(payment.recordedAt))),
  );
  if (payment.confirmedAt && payment.confirmedAt !== payment.recordedAt) {
    detailRows.push(row("Confirmed", formatReceiptTimestamp(date)));
  }
  if (payment.refundedCents > 0) {
    detailRows.push(
      row("Refunds recorded", money(payment.refundedCents)),
      row("Amount retained", money(payment.netCents)),
    );
    const taxRecorded = payment.refunds.filter((refund) => refund.reversedTaxCents !== null);
    if (taxRecorded.length > 0) {
      const reversed = taxRecorded.reduce((sum, refund) => sum + (refund.reversedTaxCents ?? 0), 0);
      detailRows.push(row("Tax returned", money(reversed) + (taxRecorded.length === payment.refunds.length ? "" : " (recorded portion)")));
    }
  }
  if (payment.visitBill) detailRows.push(row("Original visit total", money(payment.visitBill.totalCents)));
  if (payment.tax) {
    const { taxCents, subtotalCents, lines } = payment.tax;
    detailRows.push(
      row(payment.visitBill ? "Visit subtotal" : "Subtotal", money(subtotalCents)),
      row(payment.visitBill ? "Visit tax" : "Tax", money(taxCents)),
    );
    if (payment.tax.registration && taxCents > 0) detailRows.push(row("Tax registration", payment.tax.registration));
    detailRows.push(...receiptTaxLineRows(lines, money));
  }

  const refundStatus = payment.netCents === 0 ? "full" : "partial";
  const refundNote = payment.refundedCents > 0 ? ` The studio recorded a ${refundStatus} refund.` : "";
  return {
    subject: `Studio-recorded payment receipt from ${studio}`,
    headline: "Studio-recorded payment receipt",
    greeting: `Hi ${client},`,
    lead: `${studio} recorded receiving ${received} outside Hone.${refundNote}`,
    detailRows,
    contact: contactEmail ? { studioName: studio, email: contactEmail, line: `Questions? Contact ${studio} at ${contactEmail}.` } : null,
    taxDisclaimer: payment.tax
      ? payment.visitBill
        ? "Tax figures apply to the original visit bill as a whole."
        : "The tax shown is from the studio’s original payment record."
      : "Tax details are unavailable for this payment.",
    supportLine: contactEmail ? "" : `Contact ${studio} with questions about this payment.`,
    platformNote: null,
    footer: `${studio} via Hone`,
    studioDisplayName: studio,
    pdfHeading: "Studio-recorded payment receipt",
    pdfFooter: "Powered by Hone",
    issuedAt: date,
    pdfTitle: "Studio-recorded payment receipt",
    pdfFileName: `recorded-payment-receipt-${date.toISOString().slice(0, 10)}.pdf`,
  };
}
