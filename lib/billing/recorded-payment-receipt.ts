import { localDateString } from "@/lib/booking/tz";
import {
  formatReceiptAmount,
  type ExternallyCollectedMethod,
  type ReceiptDetailRow,
  type ReceiptDocument,
} from "@/lib/billing/receipt-document";
import { withReceiptNumber } from "@/lib/billing/receipt-number";
import { receiptTaxLineRows } from "@/lib/billing/receipt-tax-rows";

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
  originalFeeCents?: number | null;
  // Constraint: `balance` means the bill is what an earlier payment left, not the whole visit.
  visitBill: { id: string; totalCents: number; balance?: true } | null;
  // Constraint: what is left on an insured visit holds the insurer's part, so a receipt never calls it a balance.
  insured?: true;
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
  timezone: string;
};

export type RecordedReceiptState = "current" | "voided" | "superseded";

export const RECEIPT_METHOD_LABEL: Record<RecordedReceiptMethod, string> = {
  paid_cash: "Cash",
  paid_e_transfer: "E-transfer",
  paid_other_external: "Other",
  waived: "Fee waived",
};

export function formatReceiptDate(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", { dateStyle: "long", timeZone: timezone }).format(date);
}

const row = (label: string, value: string): ReceiptDetailRow => ({ label, value, monospace: false });

export function buildRecordedPaymentReceiptDocument(
  payment: RecordedPaymentDetails,
  identity: RecordedPaymentIdentity,
  receiptNumber: string,
  state: RecordedReceiptState = "current",
): ReceiptDocument {
  const waived = payment.method === "waived";
  const studio = identity.studioName.trim() || "Your studio";
  const client = identity.clientName.trim() || "there";
  const documentClient = identity.documentClientName?.replace(/\s+/g, " ").trim();
  const contactEmail = identity.studioContactEmail?.trim();
  const money = (cents: number) => formatReceiptAmount(cents, payment.currency);
  const date = new Date(payment.confirmedAt ?? payment.recordedAt);
  const title = waived ? "Fee waiver confirmation" : "Payment receipt";
  const { lead, rows, taxNote } = waived ? waiverFacts(payment, studio, money) : paymentFacts(payment, studio, money);
  const document: ReceiptDocument = {
    subject: `${title} from ${studio}`,
    headline: title,
    greeting: `Hi ${client},`,
    lead: state === "current" ? lead : adjustedLead(studio, waived, state),
    detailRows: [
      row("Studio", studio),
      ...(documentClient ? [row("Client", documentClient)] : []),
      ...(waived ? [] : [row("Payment method", RECEIPT_METHOD_LABEL[payment.method])]),
      row("Date", formatReceiptDate(date, identity.timezone)),
      ...rows,
    ],
    contact: contactEmail ? { studioName: studio, email: contactEmail, line: `Questions? Contact ${studio} at ${contactEmail}.` } : null,
    taxDisclaimer: taxNote,
    supportLine: contactEmail ? "" : `Contact ${studio} with questions about this ${waived ? "waiver" : "payment"}.`,
    platformNote: null,
    footer: studio,
    studioDisplayName: studio,
    pdfHeading: title,
    pdfFooter: "Powered by Hone",
    issuedAt: date,
    pdfTitle: title,
    pdfFileName: `${title.toLowerCase().replaceAll(" ", "-")}-${localDateString(date, identity.timezone)}.pdf`,
  };
  return withReceiptNumber(document, receiptNumber, payment.serviceName);
}

function adjustedLead(studio: string, waived: boolean, state: Exclude<RecordedReceiptState, "current">): string {
  const [record, paper] = waived ? ["fee waiver", "confirmation"] : ["payment", "receipt"];
  return `${studio} later ${state === "voided" ? "voided" : "corrected"} this ${record}. This ${paper} shows it as it was issued.`;
}

type ReceiptFactRows = { lead: string; rows: ReceiptDetailRow[]; taxNote: string };

// Constraint: a recorded tax appears once, as its itemized lines when there are any and otherwise as one Tax row.
function taxRows(tax: RecordedPaymentTax, money: (cents: number) => string): ReceiptDetailRow[] {
  return tax.lines.length > 0 ? receiptTaxLineRows(tax.lines, money) : [row("Tax", money(tax.taxCents))];
}

// Constraint: a waiver is not a payment, so it never shows a payment method or an amount paid.
function waiverFacts(payment: RecordedPaymentDetails, studio: string, money: (cents: number) => string): ReceiptFactRows {
  const waived = payment.amountCents;
  const fee = payment.originalFeeCents ?? null;
  const remaining = fee === null || payment.insured ? null : Math.max(0, fee - waived);
  const rows = payment.tax ? [row("Subtotal", money(payment.tax.subtotalCents)), ...taxRows(payment.tax, money)] : [];
  if (fee !== null && fee >= waived) rows.push(row("Original fee", money(fee)));
  rows.push(row("Amount waived", money(waived)));
  if (remaining !== null) rows.push(row("Remaining balance", money(remaining)));
  const lead = fee !== null && remaining
    ? `${studio} has waived ${money(waived)} of your ${money(fee)} fee. The remaining balance is ${money(remaining)}.`
    : `${studio} has waived your ${money(waived)} fee.${remaining === 0 ? " No payment is required." : ""}`;
  return { lead, rows, taxNote: "" };
}

export const INSURED_REST = { total: "Rest of visit, with insurer's part", subtotal: "Rest of visit, subtotal", tax: "Rest of visit, tax" };

function paymentFacts(payment: RecordedPaymentDetails, studio: string, money: (cents: number) => string): ReceiptFactRows {
  const { tax, visitBill, refunds, refundedCents, amountCents, insured } = payment;
  const balance = visitBill?.balance === true;
  const partOfVisit = visitBill !== null && (balance || visitBill.totalCents > amountCents);
  const rows: ReceiptDetailRow[] = [];
  if (tax) rows.push(row(partOfVisit ? (balance ? (insured ? INSURED_REST.subtotal : "Balance subtotal") : "Visit subtotal") : "Subtotal", money(tax.subtotalCents)), ...taxRows(tax, money));
  if (partOfVisit) rows.push(row(balance ? (insured ? INSURED_REST.total : "Balance after earlier payment") : "Visit total", money(visitBill.totalCents)));
  else if (tax) rows.push(row("Total", money(tax.subtotalCents + tax.taxCents)));
  rows.push(row("Amount paid", money(amountCents)));

  let lead = `Thank you for your payment of ${money(amountCents)} to ${studio}.`;
  if (partOfVisit && !(balance && insured)) lead += ` This payment is toward a ${balance ? "balance" : "visit total"} of ${money(visitBill.totalCents)}.`;
  if (refundedCents > 0) {
    lead += payment.netCents === 0 ? " This payment was refunded in full." : ` ${money(refundedCents)} of this payment was refunded.`;
    rows.push(row("Refunded", money(refundedCents)));
    const taxRecorded = refunds.filter((refund) => refund.reversedTaxCents !== null);
    if (taxRecorded.length > 0) {
      const reversed = taxRecorded.reduce((sum, refund) => sum + (refund.reversedTaxCents ?? 0), 0);
      rows.push(row("Tax refunded", money(reversed) + (taxRecorded.length === refunds.length ? "" : " (where recorded)")));
    }
    rows.push(row("Paid after refund", money(payment.netCents)));
  }
  if (tax?.registration && tax.taxCents > 0) rows.push(row("Tax registration number", tax.registration));
  return { lead, rows, taxNote: tax && partOfVisit ? `The tax shown is for the whole ${balance ? (insured ? "rest of the visit" : "balance") : "visit"}, not only this payment.` : "" };
}
