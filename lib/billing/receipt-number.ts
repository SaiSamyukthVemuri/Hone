import type { ReceiptDetailRow, ReceiptDocument } from "@/lib/billing/receipt-document";
import { receiptServiceRow } from "@/lib/billing/receipt-tax-rows";

export type ReceiptSource = "charge_attempt" | "visit_external_payment" | "settlement";
export type ReceiptReference = { source: ReceiptSource; id: string };

export function formatReceiptNumber(issued: number): string {
  return String(issued).padStart(6, "0");
}

export function receiptReferenceKey({ source, id }: ReceiptReference): string {
  return `${source}:${id.toLowerCase()}`;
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

const TREATMENT_ROWS: ReadonlySet<string> = new Set(["Service", "Appointment date"]);

// Security: an emailed receipt and its PDF name no treatment and no visit date; those stay on the signed-in copy.
export function withoutTreatmentRows(document: ReceiptDocument): ReceiptDocument {
  return { ...document, detailRows: document.detailRows.filter((row) => !TREATMENT_ROWS.has(row.label)) };
}
