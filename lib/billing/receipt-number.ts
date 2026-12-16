import type { ReceiptDetailRow, ReceiptDocument } from "@/lib/billing/receipt-document";
import { receiptServiceRow } from "@/lib/billing/receipt-tax-rows";

export type ReceiptSource = "charge_attempt" | "visit_external_payment" | "settlement";

const PREFIX: Record<ReceiptSource, string> = {
  charge_attempt: "C",
  visit_external_payment: "P",
  settlement: "S",
};

// Constraint: the payment row's immutable key, prefixed by its table, so the number is unique and never changes.
export function interimReceiptNumber(source: ReceiptSource, paymentId: string): string {
  return `${PREFIX[source]}-${paymentId.toUpperCase()}`;
}

export function withReceiptNumber(document: ReceiptDocument, receiptNumber: string, serviceName?: string | null): ReceiptDocument {
  const number: ReceiptDetailRow = { label: "Receipt number", value: receiptNumber, monospace: true };
  const rows = document.detailRows;
  let parties = 0;
  while (parties < rows.length && (rows[parties].label === "Studio" || rows[parties].label === "Client")) parties += 1;
  return {
    ...document,
    detailRows: [number, ...rows.slice(0, parties), ...receiptServiceRow(serviceName), ...rows.slice(parties)],
  };
}
