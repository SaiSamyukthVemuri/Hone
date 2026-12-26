import { known, unknown, type Fact } from "@/lib/dashboard/owner-capacity-model";
import { COLLECTED_KINDS, type Statement, type StatementKind, type TreatmentMoney } from "@/lib/finance/statement";
import type { AssembleResult } from "@/lib/finance/statement-document-assemble";
import type { VisitState } from "@/lib/finance/statement-document";

import { bucketKeyFor, type BucketUnit, type LocalDate, type PeriodWindow } from "./period";
import { matchesPractitioner, type PractitionerFilter } from "./visit-metrics";

export type MoneyBasis = "visit_date";
export const MONEY_BASIS: MoneyBasis = "visit_date";

export const MONEY_BASIS_NOTE =
  "Grouped by visit date, the date of the appointment. A payment is counted with its visit, not on the day it was made.";

export type MoneyClass = "completed_visit" | "fee" | "uncompleted_payment" | "other_booking";
export type MoneyClassMap = ReadonlyMap<string, MoneyClass>;

export type AssembledForSplit = Pick<AssembleResult, "visits" | "feeItems" | "statement">;

export function classifyMoney(assembled: AssembledForSplit): MoneyClassMap {
  const out = new Map<string, MoneyClass>();
  for (const v of assembled.statement.visits) out.set(v.appointmentId, "other_booking");
  for (const v of assembled.visits) if (v.eligibility === undefined || v.eligibility === "treatment") out.set(v.appointmentId, "completed_visit");
  for (const f of assembled.feeItems) out.set(f.appointmentId, f.reason === "uncompleted_booking_payment" ? "uncompleted_payment" : "fee");
  return out;
}

export type CollectedSplit = {
  completedVisitsCents: number;
  feesCents: number;
  uncompletedPaymentsCents: number;
  otherBookingsCents: number;
  onDocumentCents: number;
  totalCents: number;
};

export type SplitFailure = "split_mismatch" | "unreadable_amount" | "unclassified_appointment";
export type SplitResult = { ok: true; split: CollectedSplit } | { ok: false; reason: SplitFailure };

const COLLECTED = new Set<StatementKind>(COLLECTED_KINDS);

export function splitCollected(assembled: AssembledForSplit, classes: MoneyClassMap = classifyMoney(assembled)): SplitResult {
  let visits = 0;
  let fees = 0;
  let uncompleted = 0;
  let other = 0;
  for (const v of assembled.statement.visits) {
    for (const line of v.lines) {
      if (!COLLECTED.has(line.kind)) continue;
      if (line.cents === null || !Number.isSafeInteger(line.cents)) return { ok: false, reason: "unreadable_amount" };
      const cls = classes.get(v.appointmentId);
      if (cls === undefined) return { ok: false, reason: "unclassified_appointment" };
      if (cls === "completed_visit") visits += line.cents;
      else if (cls === "fee") fees += line.cents;
      else if (cls === "uncompleted_payment") uncompleted += line.cents;
      else other += line.cents;
    }
  }
  const total = visits + fees + uncompleted + other;
  if (total !== assembled.statement.all.collectedCents) return { ok: false, reason: "split_mismatch" };
  return {
    ok: true,
    split: { completedVisitsCents: visits, feesCents: fees, uncompletedPaymentsCents: uncompleted, otherBookingsCents: other, onDocumentCents: visits + fees + uncompleted, totalCents: total },
  };
}

export type CollectedScope = "all_money" | "completed_visits_only";
export const DEFAULT_COLLECTED_SCOPE: CollectedScope = "all_money";

export function headlineCollected(split: CollectedSplit, scope: CollectedScope = DEFAULT_COLLECTED_SCOPE): number {
  return scope === "all_money" ? split.totalCents : split.completedVisitsCents;
}

export type CollectedCaveats = {
  refundedInFullCents: number;
  refundedPartialCents: number;
  unresolvedCount: number;
  otherCurrencyCount: number;
  excludedCount: number;
  unreadableCount: number;
};

export function collectedCaveats(statement: Statement): CollectedCaveats {
  const k = statement.all.kinds;
  return {
    refundedInFullCents: k.refunded_card_session.cents + k.refunded_card_fee.cents,
    refundedPartialCents: k.refunded_partial.cents,
    unresolvedCount: k.unresolved.count,
    otherCurrencyCount: k.other_currency.count,
    excludedCount: k.excluded.count,
    unreadableCount: k.unreadable.count,
  };
}

export type PaidVisit = { appointmentId: string; state: VisitState; paidCents: number; refundedCents: number; waivedCents: number; treatment?: Pick<TreatmentMoney, "keptCents" | "refundedCents"> };

export type AveragePaid = {
  averageCents: Fact<number>;
  numeratorCents: number;
  denominatorVisits: number;
  excludedUnknownVisits: number;
  completedVisits: number;
};

// Constraint: a visit waived or refunded in full is not a paid visit, the same rule Books uses.
function keptNothing(v: PaidVisit): boolean {
  const waived = v.waivedCents > 0 && v.state !== "confirmed_unpaid";
  const onlyFeeKept = v.treatment !== undefined && v.treatment.keptCents !== null && v.treatment.keptCents <= 0 && (v.treatment.refundedCents > 0 || waived);
  return onlyFeeKept || (v.paidCents === 0 && (v.refundedCents > 0 || waived));
}

export function averagePaidPerVisit(visits: readonly PaidVisit[]): AveragePaid {
  const seen = new Set<string>();
  let num = 0;
  let den = 0;
  let unknownCount = 0;
  let returned = 0;
  let total = 0;
  for (const v of visits) {
    if (seen.has(v.appointmentId)) continue;
    seen.add(v.appointmentId);
    total++;
    if (v.state === "unknown") {
      unknownCount++;
      continue;
    }
    if (keptNothing(v)) {
      returned++;
      continue;
    }
    num += v.paidCents;
    den++;
  }
  return {
    averageCents: den === 0 ? unknown(returned > 0 && unknownCount === 0 ? "Every completed visit was waived or refunded in full." : "No completed visit has a payment that can be established.") : known(Math.floor((2 * num + den) / (2 * den))),
    numeratorCents: num,
    denominatorVisits: den,
    excludedUnknownVisits: unknownCount,
    completedVisits: total,
  };
}

export type SeriesPoint = { key: string; collectedCents: number; completedVisits: number };

export type SeriesFailure = "line_outside_window" | "unreadable_amount" | "unclassified_appointment" | "series_differs_from_collected";

export function collectionsSeries(args: {
  window: PeriodWindow;
  unit?: BucketUnit;
  buckets: ReadonlyArray<{ key: string }>;
  statement: Statement;
  localDateByAppointment: ReadonlyMap<string, LocalDate>;
  classes: MoneyClassMap;
  scope?: CollectedScope;
}): { ok: true; points: SeriesPoint[] } | { ok: false; reason: SeriesFailure } {
  const scope = args.scope ?? DEFAULT_COLLECTED_SCOPE;
  const byKey = new Map<string, SeriesPoint>(args.buckets.map((b) => [b.key, { key: b.key, collectedCents: 0, completedVisits: 0 }]));
  for (const [id, date] of args.localDateByAppointment) {
    if (args.classes.get(id) !== "completed_visit") continue;
    const key = bucketKeyFor(date, args.window, args.unit);
    if (key !== null) byKey.get(key)!.completedVisits++;
  }
  for (const v of args.statement.visits) {
    for (const line of v.lines) {
      if (!COLLECTED.has(line.kind)) continue;
      if (line.cents === null || !Number.isSafeInteger(line.cents)) return { ok: false, reason: "unreadable_amount" };
      const cls = args.classes.get(v.appointmentId);
      if (cls === undefined) return { ok: false, reason: "unclassified_appointment" };
      if (scope === "completed_visits_only" && cls !== "completed_visit") continue;
      const date = args.localDateByAppointment.get(v.appointmentId);
      const key = date === undefined ? null : bucketKeyFor(date, args.window, args.unit);
      if (key === null) return { ok: false, reason: "line_outside_window" };
      byKey.get(key)!.collectedCents += line.cents;
    }
  }
  const points = args.buckets.map((b) => byKey.get(b.key)!);
  if (scope === "all_money" && points.reduce((n, p) => n + p.collectedCents, 0) !== args.statement.all.collectedCents) {
    return { ok: false, reason: "series_differs_from_collected" };
  }
  return { ok: true, points };
}

export type Change =
  | { kind: "percent"; percent: number }
  | { kind: "none_recorded" }
  | { kind: "unavailable" };

export function percentChange(now: number | null, previous: number | null): Change {
  if (now === null || previous === null || !Number.isFinite(now) || !Number.isFinite(previous)) return { kind: "unavailable" };
  if (previous === 0) return { kind: "none_recorded" };
  return { kind: "percent", percent: ((now - previous) / Math.abs(previous)) * 100 };
}

export function collectedForFilter(statement: Statement, filter: PractitionerFilter): number {
  if (filter.kind === "all") return statement.all.collectedCents;
  const wantId = filter.kind === "unattributed" ? null : filter.practitionerId;
  const bucket = statement.byPractitioner.find((b) => matchesPractitioner({ practitionerId: b.practitionerId }, filter) && b.practitionerId === wantId);
  return bucket ? bucket.bucket.collectedCents : 0;
}

export function practitionerBucketsReconcile(statement: Statement): boolean {
  return statement.byPractitioner.reduce((n, b) => n + b.bucket.collectedCents, 0) === statement.all.collectedCents;
}
