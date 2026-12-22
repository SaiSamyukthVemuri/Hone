import { resolvePeriodRange } from "@/lib/booking/reporting-period";
import { addDays } from "@/lib/booking/tz";
import { daysBetween } from "@/lib/business-analytics/period";

import { monthSegments, type Period } from "./period";
import { revenueForPeriod, type PaymentMethodKey, type RevenueBook, type RevenueEntry } from "./revenue";

export type CollectionUnit = "day" | "week" | "month";
export const COLLECTION_UNITS: readonly CollectionUnit[] = ["day", "week", "month"];
const MOST_DAYS: Record<CollectionUnit, number> = { day: 31, week: 184, month: Infinity };

const periodDays = (p: Period): number => daysBetween(p.start, p.end) + 1;
export const unitFits = (unit: CollectionUnit, period: Period): boolean => periodDays(period) <= MOST_DAYS[unit];
export function defaultUnit(period: Period): CollectionUnit {
  const days = periodDays(period);
  return days <= 14 ? "day" : days <= 62 ? "week" : "month";
}

export type CollectionBucket = Period & { readonly grossCents: number; readonly refundsCents: number; readonly netCents: number };

// Constraint: days that have not come yet are left out rather than drawn as zero collected.
export function collectionBuckets(book: RevenueBook, period: Period, unit: CollectionUnit, today: string): CollectionBucket[] | null {
  const lastPaid = book.entries.reduce((d, e) => (e.date > d && e.date <= period.end ? e.date : d), today);
  const end = lastPaid < period.end ? lastPaid : period.end;
  if (end < period.start) return [];
  const spans = unit === "month" ? monthSegments(period).filter((s) => s.start <= end) : daySpans({ start: period.start, end }, unit);
  const out: CollectionBucket[] = [];
  for (const { start, end: last } of spans) {
    const r = revenueForPeriod(book, { start, end: last });
    if (!r.ok) return null;
    out.push({ start, end: last, grossCents: r.totals.grossCollectedCents, refundsCents: r.totals.refundsCents, netCents: r.totals.netCollectedCents });
  }
  return out;
}

function daySpans(period: Period, unit: "day" | "week"): Period[] {
  const out: Period[] = [];
  for (let start = period.start; start <= period.end; ) {
    const last = unit === "day" ? start : addDays(resolvePeriodRange(start, "week").endLocalExclusive, -1);
    out.push({ start, end: last < period.end ? last : period.end });
    start = addDays(last, 1);
  }
  return out;
}

export type CollectedView = "net" | "gross" | "refunds" | PaymentMethodKey;
export type CollectedRow = { readonly appointmentId: string | null; readonly date: string; readonly practitioner: string; readonly feeOnly: boolean; readonly cents: number };

export function collectedRows(entries: readonly RevenueEntry[], view: CollectedView): CollectedRow[] {
  const centsOf = (e: RevenueEntry) => (view === "net" ? e.netCollectedCents : view === "gross" ? e.grossCollectedCents : view === "refunds" ? -e.refundsCents : e.methods?.[view] ?? 0);
  return entries
    .filter((e) => (view === "net" ? e.grossCollectedCents !== 0 : centsOf(e) !== 0))
    .map((e) => ({ appointmentId: e.appointmentId ?? null, date: e.date, practitioner: e.practitioner, feeOnly: e.feeOnly === true, cents: centsOf(e) }))
    .sort((a, b) => b.date.localeCompare(a.date));
}
