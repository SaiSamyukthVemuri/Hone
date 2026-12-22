import { resolvePeriodRange, type ReportingPeriod } from "@/lib/booking/reporting-period";
import { addDays } from "@/lib/booking/tz";
import type { MissingReason } from "@/lib/business-analytics/service-value";

import type { Period } from "./period";

export type VisitBucket = "completed" | "upcoming" | "past_open" | "cancelled" | "no_show";
export const VISIT_BUCKETS: readonly VisitBucket[] = ["completed", "upcoming", "past_open", "cancelled", "no_show"];
export type ValueGroup = VisitBucket | "booked";
const BOOKED: readonly VisitBucket[] = ["completed", "upcoming", "past_open"];

export type VisitValue =
  | { readonly cents: number; readonly basis: "list_price" }
  | { readonly cents: null; readonly reason: "no_service" | "no_list_price" };

export type RecordedPrice =
  | { readonly basis: "agreed_fee" | "visit_bill"; readonly priceCents: number; readonly taxCents: number }
  | { readonly basis: null; readonly reason: MissingReason };

export type ServiceVisit = {
  readonly id: string;
  readonly date: string;
  readonly startsAt: string;
  readonly minutes: number | null;
  readonly bucket: VisitBucket;
  readonly clientId: string | null;
  readonly client: string;
  readonly practitionerId: string | null;
  readonly practitioner: string;
  readonly service: string | null;
  readonly value: VisitValue;
  readonly counted: { readonly bookedCents: number; readonly completedCents: number };
  readonly recorded: RecordedPrice | null;
};

export type ServiceBook = Period & { readonly today: string; readonly visits: readonly ServiceVisit[] };
export type ServiceBookRead = { readonly ok: true; readonly book: ServiceBook } | { readonly ok: false; readonly reason: "refused" | "read_failed" | "too_many" | "too_long" };

export type ValueSum = { readonly cents: number; readonly visits: number; readonly unpriced: number };
export type ServiceTotals = Readonly<Record<ValueGroup, ValueSum>>;

// Constraint: a visit is past only once it has ended, as in Outstanding payments and on the dashboard.
export function bucketOf(status: string, endsAt: string, now: Date): VisitBucket | null {
  if (status === "completed" || status === "cancelled" || status === "no_show") return status;
  if (status !== "confirmed") return null;
  return Date.parse(endsAt) > now.getTime() ? "upcoming" : "past_open";
}

// Constraint: booked and completed follow lib/finance/practice-money; cancelled and no-show stay outside.
export function centsIn(v: ServiceVisit, group: ValueGroup): number {
  if (group === "completed") return v.counted.completedCents;
  return group === "cancelled" || group === "no_show" ? v.value.cents ?? 0 : v.counted.bookedCents;
}

export function visitsInGroup(visits: readonly ServiceVisit[], group: ValueGroup): readonly ServiceVisit[] {
  return visits.filter((v) => (group === "booked" ? BOOKED.includes(v.bucket) : v.bucket === group));
}

export function sumOf(visits: readonly ServiceVisit[], group: ValueGroup): ValueSum {
  const mine = visitsInGroup(visits, group);
  return { cents: mine.reduce((n, v) => n + centsIn(v, group), 0), visits: mine.length, unpriced: mine.filter((v) => v.value.cents === null).length };
}

export function serviceTotals(visits: readonly ServiceVisit[]): ServiceTotals {
  return { booked: sumOf(visits, "booked"), completed: sumOf(visits, "completed"), upcoming: sumOf(visits, "upcoming"), past_open: sumOf(visits, "past_open"), cancelled: sumOf(visits, "cancelled"), no_show: sumOf(visits, "no_show") };
}

export const covers = (book: Period, period: Period): boolean => period.start >= book.start && period.end <= book.end;

export function visitsIn(book: ServiceBook, period: Period): readonly ServiceVisit[] | null {
  return covers(book, period) ? book.visits.filter((v) => v.date >= period.start && v.date <= period.end) : null;
}

export const SERVICE_SCOPES: readonly ReportingPeriod[] = ["today", "week", "month"];

export function scopePeriod(today: string, scope: ReportingPeriod): Period {
  const r = resolvePeriodRange(today, scope);
  return { start: r.startLocal, end: addDays(r.endLocalExclusive, -1) };
}

export const AHEAD_DAYS = [7, 30, 60, 90] as const;
export type AheadDays = (typeof AHEAD_DAYS)[number];

export const aheadPeriod = (today: string, days: number): Period => ({ start: today, end: addDays(today, days - 1) });

export type AheadSpan = Period & ValueSum;

export function aheadSpans(visits: readonly ServiceVisit[], today: string, days: number): AheadSpan[] {
  const last = aheadPeriod(today, days).end;
  const step = days <= 7 ? 1 : 7;
  const spans: AheadSpan[] = [];
  for (let start = today; start <= last; start = addDays(start, step)) {
    const end = addDays(start, step - 1) < last ? addDays(start, step - 1) : last;
    spans.push({ start, end, ...sumOf(visits.filter((v) => v.date >= start && v.date <= end), "upcoming") });
  }
  return spans;
}

export function overviewRange(today: string): Period {
  const all = [scopePeriod(today, "week"), scopePeriod(today, "month"), aheadPeriod(today, Math.max(...AHEAD_DAYS))];
  return { start: all.map((p) => p.start).sort()[0]!, end: all.map((p) => p.end).sort().at(-1)! };
}

export type RecordedValue = { readonly cents: number; readonly visits: number; readonly missing: number };

// Constraint: this is Analytics' completed service value, where a visit bill counts with its tax.
export function recordedValue(visits: readonly ServiceVisit[]): RecordedValue {
  let cents = 0, count = 0, missing = 0;
  for (const v of visitsInGroup(visits, "completed")) {
    if (!v.recorded || v.recorded.basis === null) { missing += 1; continue; }
    count += 1;
    cents += v.recorded.priceCents + (v.recorded.basis === "visit_bill" ? v.recorded.taxCents : 0);
  }
  return { cents, visits: count, missing };
}
