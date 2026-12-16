import { receiptRegistration, type TaxRegistrationSnapshot } from "./tax/receipt-registration";
import { formatReceiptAmount, type ReceiptDocument } from "@/lib/billing/receipt-document";
import { isReceiptRouteId } from "@/lib/billing/receipt-view-href";
import { isRealLocalDate } from "@/lib/business-analytics/period";

type TaxSnapshot = TaxRegistrationSnapshot & {
  tax_settings_id?: string | null;
  tax_date?: string | null;
  subtotal_cents?: number | null;
  tax_cents?: number | null;
};

type OriginalBill = TaxSnapshot & {
  id: string;
  studio_id: string;
  appointment_id: string;
  currency: string;
  total_cents: number;
};

export type CardReceiptTaxEvidence = TaxSnapshot & {
  amount_cents: number;
  currency: string;
  appointment_id?: string | null;
  visit_bill_id?: string | null;
  receipt_bill?: OriginalBill | null;
};

function isNonnegativeCents(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function withRecordedCardTax(document: ReceiptDocument, attempt: CardReceiptTaxEvidence, studioId: string): ReceiptDocument | null {
  const billId = attempt.visit_bill_id;
  const bill = attempt.receipt_bill;
  if (billId != null && (!isReceiptRouteId(billId) || !bill || bill.id !== billId
    || bill.studio_id !== studioId.toLowerCase() || !isReceiptRouteId(attempt.appointment_id)
    || bill.appointment_id !== attempt.appointment_id
    || bill.currency !== attempt.currency || !isNonnegativeCents(bill.total_cents)
    || bill.total_cents < attempt.amount_cents)) {
    return null;
  }
  if (billId == null && bill != null) return null;
  const snapshot = bill ?? attempt;
  const total = bill?.total_cents ?? attempt.amount_cents;
  const { tax_settings_id, tax_date, subtotal_cents, tax_cents } = snapshot;
  if (tax_settings_id == null && tax_date == null && subtotal_cents == null && tax_cents == null) return document;
  if (!isReceiptRouteId(tax_settings_id) || !isRealLocalDate(tax_date) || !isNonnegativeCents(subtotal_cents)
    || !isNonnegativeCents(tax_cents) || subtotal_cents + tax_cents !== total) {
    return null;
  }
  const money = (cents: number) => formatReceiptAmount(cents, attempt.currency);
  const detailRows = bill
    ? [
      ...document.detailRows,
      { label: "Original visit total", value: money(total), monospace: false },
      { label: "Visit subtotal", value: money(subtotal_cents), monospace: false },
      { label: "Visit tax", value: money(tax_cents), monospace: false },
    ]
    : [
      ...document.detailRows,
      { label: "Subtotal", value: money(subtotal_cents), monospace: false },
      { label: "Tax", value: money(tax_cents), monospace: false },
    ];
  const registration = receiptRegistration(snapshot, studioId, tax_settings_id);
  if (registration && tax_cents > 0) detailRows.push({ label: "Tax registration", value: registration, monospace: false });
  return {
    ...document,
    detailRows,
    taxDisclaimer: bill
      ? "Tax figures apply to the original visit bill as a whole."
      : "The tax shown is from the original charge record.",
  };
}
