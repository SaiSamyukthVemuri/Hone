import type { ReceiptDetailRow } from "@/lib/billing/receipt-document";
import { displayTaxLabel } from "@/lib/billing/tax/tax-label";

export type ReceiptTaxLine = { label: string; rateMilliPct: number; taxCents: number };

export function receiptTaxLabel(label: string): string {
  return displayTaxLabel(label.trim());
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
