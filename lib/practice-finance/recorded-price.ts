import { divRoundHalfUp } from "@/lib/billing/tax/engine";
import { resolveVisitPrice, type PriceCandidate } from "@/lib/business-analytics/service-value";

import type { RecordedPrice } from "./service-book";

export type SettlementPriceRow = { readonly id: string; readonly appointment_id: string; readonly currency: string | null; readonly quoted_amount_cents: number | null; readonly subtotal_cents: number | null; readonly tax_cents: number | null };
export type BillPriceRow = { readonly appointment_id: string; readonly currency: string | null; readonly total_cents: number | null; readonly tax_cents: number | null };
export type TaxRateRow = { readonly sale_id: string; readonly rate_milli_pct: number };

export const needsTaxRate = (s: SettlementPriceRow): boolean => (s.tax_cents ?? 0) > 0 && s.subtotal_cents !== s.quoted_amount_cents;

function byKey<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const list = out.get(key(row));
    if (list) list.push(row); else out.set(key(row), [row]);
  }
  return out;
}

// Constraint: the same evidence rule as Analytics; tax on an agreed fee follows the rates recorded on that sale.
export function recordedPrices(input: { appointmentIds: readonly string[]; currency: string; settlements: readonly SettlementPriceRow[]; bills: readonly BillPriceRow[]; rates: readonly TaxRateRow[] }): Map<string, RecordedPrice> {
  const own = (row: { currency: string | null }) => !row.currency || row.currency.toLowerCase() === input.currency.toLowerCase();
  const settlements = byKey(input.settlements.filter(own), (s) => s.appointment_id);
  const bills = byKey(input.bills.filter(own), (b) => b.appointment_id);
  const rates = byKey(input.rates, (r) => r.sale_id);
  const priceOf = (id: string): RecordedPrice => {
    const sales = settlements.get(id) ?? [];
    const bill = bills.get(id)?.[0];
    const candidates: PriceCandidate[] = [...sales.map((s) => s.quoted_amount_cents), ...(bills.get(id) ?? []).map((b) => b.total_cents)].map((cents) => ({ evidence: "recorded_at_visit", cents }));
    const price = resolveVisitPrice(candidates);
    if (price.state === "missing") return { basis: null, reason: price.reason };
    if (bill) return { basis: "visit_bill", priceCents: price.cents - (bill.tax_cents ?? 0), taxCents: bill.tax_cents ?? 0 };
    const taxes = sales.map((s) => (needsTaxRate(s) ? taxOn(price.cents, rates.get(s.id) ?? []) : s.tax_cents ?? 0));
    return taxes.includes(null) ? { basis: null, reason: "unreadable" } : { basis: "agreed_fee", priceCents: price.cents, taxCents: Math.max(...(taxes as number[])) };
  };
  return new Map(input.appointmentIds.map((id) => [id, priceOf(id)]));
}

function taxOn(priceCents: number, rates: readonly TaxRateRow[]): number | null {
  return rates.length === 0 ? null : rates.reduce((n, r) => n + Number(divRoundHalfUp(BigInt(priceCents) * BigInt(r.rate_milli_pct), 100000n)), 0);
}
