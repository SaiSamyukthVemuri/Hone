import type { SupabaseClient } from "@supabase/supabase-js";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { divRoundHalfUp } from "@/lib/billing/tax/engine";
import { displayTaxLabel } from "@/lib/billing/tax/tax-label";

export type RecordedTaxLine = { label: string; rateMilliPct: number; taxCents: number };
export type RecordedTax = { subtotalCents: number; taxCents: number; lines: ReadonlyArray<{ label: string; taxCents: number }> };
export type RecordedTaxLines = { ok: true; bySale: Map<string, RecordedTaxLine[]> } | { ok: false };

type LineRow = { sale_id: string; label?: string | null; rate_milli_pct: number; tax_cents?: number | null };

export async function readRecordedTaxLines(
  supabase: SupabaseClient,
  studioId: string,
  saleKind: "settlement" | "visit_bill",
  saleIds: readonly string[],
): Promise<RecordedTaxLines> {
  const bySale = new Map<string, RecordedTaxLine[]>();
  if (saleIds.length === 0) return { ok: true, bySale };
  const read = await readInChunks<LineRow>(saleIds, (chunk) =>
    supabase.from("sale_tax_lines").select("sale_id, label, rate_milli_pct, tax_cents").eq("studio_id", studioId).eq("sale_kind", saleKind).in("sale_id", chunk).order("id"),
  );
  if (!read.ok) return { ok: false };
  for (const r of read.rows) {
    const line = { label: r.label ? displayTaxLabel(r.label) : "Tax", rateMilliPct: r.rate_milli_pct, taxCents: r.tax_cents ?? 0 };
    bySale.set(r.sale_id, [...(bySale.get(r.sale_id) ?? []), line]);
  }
  return { ok: true, bySale };
}

// Constraint: tax lines belong to a bill's first version; a price reduction writes later versions without lines.
export async function readBillTaxLines(supabase: SupabaseClient, studioId: string, appointmentIds: readonly string[]): Promise<RecordedTaxLines> {
  if (appointmentIds.length === 0) return { ok: true, bySale: new Map() };
  const first = await readInChunks<{ id: string; appointment_id: string }>(appointmentIds, (chunk) =>
    supabase.from("visit_bills").select("id, appointment_id").eq("studio_id", studioId).is("supersedes_id", null).in("appointment_id", chunk),
  );
  if (!first.ok) return { ok: false };
  const lines = await readRecordedTaxLines(supabase, studioId, "visit_bill", first.rows.map((b) => b.id));
  if (!lines.ok) return { ok: false };
  return { ok: true, bySale: new Map(first.rows.map((b) => [b.appointment_id, lines.bySale.get(b.id) ?? []])) };
}

// Constraint: only tax recorded with the sale counts, never current settings; null means it cannot be read.
export function taxOnRecordedFee(feeCents: number, sale: { taxCents?: number | null; taxLines?: ReadonlyArray<RecordedTaxLine> }): RecordedTax | null {
  const recorded = sale.taxLines ?? [];
  if (recorded.length === 0 && (sale.taxCents ?? 0) > 0) return null;
  if (recorded.some((l) => !Number.isSafeInteger(l.rateMilliPct) || l.rateMilliPct < 0)) return null;
  const lines = recorded.map((l) => ({ label: l.label, taxCents: Number(divRoundHalfUp(BigInt(feeCents) * BigInt(l.rateMilliPct), 100000n)) }));
  return { subtotalCents: feeCents, taxCents: lines.reduce((n, l) => n + l.taxCents, 0), lines };
}

export function recordedBillTax(
  bill: { subtotal_cents?: number | null; tax_cents?: number | null },
  saleLines: ReadonlyArray<RecordedTaxLine>,
): RecordedTax | null {
  if (typeof bill.subtotal_cents !== "number" || typeof bill.tax_cents !== "number") return null;
  const itemised = saleLines.reduce((n, l) => n + l.taxCents, 0) === bill.tax_cents;
  const lines = itemised
    ? saleLines.map((l) => ({ label: l.label, taxCents: l.taxCents }))
    : [{ label: saleLines.map((l) => l.label).join(" and ") || "Tax", taxCents: bill.tax_cents }];
  return { subtotalCents: bill.subtotal_cents, taxCents: bill.tax_cents, lines };
}

export function formatRecordedTax(tax: RecordedTax | null | undefined, fmt: (cents: number) => string, settledCents = 0): string | null {
  if (!tax || tax.taxCents <= 0) return null;
  const parts = [`Service ${fmt(tax.subtotalCents)}`, ...tax.lines.map((l) => `${l.label} ${fmt(l.taxCents)}`)].join(" + ");
  return settledCents > 0 ? `${parts}, less ${fmt(settledCents)} already settled` : parts;
}
