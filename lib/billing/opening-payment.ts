import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { readRecordedTaxLines, type RecordedTax } from "@/lib/billing/tax/recorded-sale-tax";
import type { ExternalMethod } from "@/lib/billing/visit-payments-core";

export type OpeningPayment = { id: string; method: ExternalMethod; amountCents: number; recordedAt: string; tax: RecordedTax | null };

type Row = { id: string; method: string; amount_cents: number; recorded_at: string; tax_settings_id: string | null; subtotal_cents: number | null; tax_cents: number | null };

// Constraint: a balance bill names the recorded payment before it; a link that cannot be read fails the whole read.
export async function readOpeningPayments(supabase: SupabaseClient, studioId: string, settlementIds: readonly string[]): Promise<{ ok: true; byId: Map<string, OpeningPayment> } | { ok: false }> {
  const byId = new Map<string, OpeningPayment>();
  if (settlementIds.length === 0) return { ok: true, byId };
  const read = await readInChunks<Row>(settlementIds, (chunk) =>
    supabase.from("appointment_settlements").select("id, method, amount_cents, recorded_at, tax_settings_id, subtotal_cents, tax_cents").eq("studio_id", studioId).in("id", chunk),
  );
  if (!read.ok || read.rows.length !== new Set(settlementIds).size) return { ok: false };
  const lines = await readRecordedTaxLines(supabase, studioId, "settlement", read.rows.filter((r) => r.tax_settings_id != null).map((r) => r.id));
  if (!lines.ok) return { ok: false };
  for (const r of read.rows) {
    const taxed = r.tax_settings_id != null && typeof r.subtotal_cents === "number" && typeof r.tax_cents === "number";
    byId.set(r.id, {
      id: r.id, method: r.method as ExternalMethod, amountCents: r.amount_cents, recordedAt: r.recorded_at,
      tax: taxed ? { subtotalCents: r.subtotal_cents as number, taxCents: r.tax_cents as number, lines: (lines.bySale.get(r.id) ?? []).map((l) => ({ label: l.label, taxCents: l.taxCents })) } : null,
    });
  }
  return { ok: true, byId };
}

// The whole visit's recorded tax: the first payment's part plus the balance's part.
export function visitTaxWithOpening(opening: Pick<OpeningPayment, "tax">, balance: RecordedTax | null | undefined): RecordedTax | null {
  if (!opening.tax || !balance) return null;
  const lines = new Map<string, number>();
  for (const l of [...balance.lines, ...opening.tax.lines]) lines.set(l.label, (lines.get(l.label) ?? 0) + l.taxCents);
  return {
    subtotalCents: opening.tax.subtotalCents + balance.subtotalCents,
    taxCents: opening.tax.taxCents + balance.taxCents,
    lines: [...lines].map(([label, taxCents]) => ({ label, taxCents })),
  };
}

// Constraint: a recorded payment and bill payments on one visit are one visit's money only when the live bill names that payment.
export async function balanceBillsFollow(supabase: SupabaseClient, studioId: string, settlementByVisit: ReadonlyMap<string, string>): Promise<boolean> {
  if (settlementByVisit.size === 0) return true;
  const bills = await readInChunks<{ appointment_id: string; opening_settlement_id: string | null }>([...settlementByVisit.keys()], (chunk) =>
    supabase.from("visit_bills").select("appointment_id, opening_settlement_id").eq("studio_id", studioId).is("superseded_at", null).in("appointment_id", chunk),
  );
  if (!bills.ok) return false;
  const follows = new Map(bills.rows.map((b) => [b.appointment_id, b.opening_settlement_id]));
  return [...settlementByVisit].every(([visit, settlement]) => follows.get(visit) === settlement);
}
