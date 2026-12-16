import type { ReceiptDetailRow } from "@/lib/billing/receipt-document";

export type ReceiptTaxLine = { label: string; rateMilliPct: number; taxCents: number };

const TAX_ABBREVIATION = /\b(hst|gst|pst|qst|rst)\b/gi;

export function receiptTaxLabel(label: string): string {
  return label.trim().replace(TAX_ABBREVIATION, (abbreviation) => abbreviation.toUpperCase());
}

export function receiptTaxLineRows(lines: readonly ReceiptTaxLine[], money: (cents: number) => string): ReceiptDetailRow[] {
  return lines.map((line) => ({
    label: `${receiptTaxLabel(line.label)} (${line.rateMilliPct / 1000}%)`,
    value: money(line.taxCents),
    monospace: false,
  }));
}

export function receiptServiceRow(serviceName: string | null | undefined): ReceiptDetailRow[] {
  const name = serviceName?.replace(/\s+/g, " ").trim();
  return name ? [{ label: "Service", value: name, monospace: false }] : [];
}
