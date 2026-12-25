import "server-only";

import type { ReceiptTaxLine } from "@/lib/billing/receipt-tax-rows";
import type { createClient } from "@/lib/supabase/server";

type SignedInClient = Awaited<ReturnType<typeof createClient>>;
type TaxLineRow = { label: string | null; rate_milli_pct: number | null; tax_cents: number | null };

const MAX_LINES = 20;

// Constraint: null when the lines do not add up to the sale's recorded tax.
export async function readSaleTaxLines(
  supabase: SignedInClient,
  sale: { studioId: string; kind: "visit_bill" | "charge_attempt"; id: string; taxDate: string; taxCents: number },
): Promise<ReceiptTaxLine[] | null> {
  const { data, error } = await supabase.from("sale_tax_lines")
    .select("label, rate_milli_pct, tax_cents")
    .eq("studio_id", sale.studioId).eq("sale_kind", sale.kind).eq("sale_id", sale.id).eq("tax_date", sale.taxDate)
    .order("id").limit(MAX_LINES + 1)
    .overrideTypes<TaxLineRow[], { merge: false }>();
  if (error || !data || data.length > MAX_LINES) return null;
  const lines: ReceiptTaxLine[] = [];
  for (const row of data) {
    if (!row.label?.trim() || !Number.isSafeInteger(row.rate_milli_pct) || (row.rate_milli_pct ?? 0) <= 0
      || !Number.isSafeInteger(row.tax_cents) || (row.tax_cents ?? -1) < 0) return null;
    lines.push({ label: row.label, rateMilliPct: row.rate_milli_pct!, taxCents: row.tax_cents! });
  }
  if (lines.length > 0 && lines.reduce((sum, line) => sum + line.taxCents, 0) !== sale.taxCents) return null;
  return lines;
}
