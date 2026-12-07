import type { CollectedSplit } from "./money-metrics";

export type CompletedVisitMoney = {
  appointmentId: string;
  priceCents: number | null;
  collectedCents: number;
  collectedRows: number;
};

export type ReconciliationLine = {
  serviceValueCents: number;
  collectedAbovePriceCents: number;
  collectedBelowPriceCents: number;
  collectedOnNoEvidenceCents: number;
  feesCents: number;
  uncompletedPaymentsCents: number;
  otherBookingsCents: number;
  collectedCents: number;
  possibleDoubleRecording: { visits: number; aboveCents: number };
};

export type LineFailure = "unreadable_amount" | "completed_money_differs_from_split" | "identity_failed";
export type LineResult = { ok: true; line: ReconciliationLine } | { ok: false; reason: LineFailure };

const isCents = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

export function serviceValueToCollected(visits: readonly CompletedVisitMoney[], split: CollectedSplit): LineResult {
  const seen = new Set<string>();
  let service = 0;
  let above = 0;
  let below = 0;
  let noEvidence = 0;
  let keptOnCompleted = 0;
  let doubleVisits = 0;
  let doubleAbove = 0;
  for (const v of visits) {
    if (seen.has(v.appointmentId)) continue;
    seen.add(v.appointmentId);
    if (!isCents(v.collectedCents) || !Number.isSafeInteger(v.collectedRows) || v.collectedRows < 0 || (v.priceCents !== null && !isCents(v.priceCents))) {
      return { ok: false, reason: "unreadable_amount" };
    }
    keptOnCompleted += v.collectedCents;
    if (v.priceCents === null) {
      noEvidence += v.collectedCents;
      continue;
    }
    service += v.priceCents;
    if (v.collectedCents > v.priceCents) {
      const diff = v.collectedCents - v.priceCents;
      above += diff;
      if (v.collectedRows >= 2) {
        doubleVisits += 1;
        doubleAbove += diff;
      }
    } else below += v.priceCents - v.collectedCents;
  }
  if (keptOnCompleted !== split.completedVisitsCents) return { ok: false, reason: "completed_money_differs_from_split" };
  const total = service + above - below + noEvidence + split.feesCents + split.uncompletedPaymentsCents + split.otherBookingsCents;
  if (total !== split.totalCents) return { ok: false, reason: "identity_failed" };
  return {
    ok: true,
    line: {
      serviceValueCents: service,
      collectedAbovePriceCents: above,
      collectedBelowPriceCents: below,
      collectedOnNoEvidenceCents: noEvidence,
      feesCents: split.feesCents,
      uncompletedPaymentsCents: split.uncompletedPaymentsCents,
      otherBookingsCents: split.otherBookingsCents,
      collectedCents: total,
      possibleDoubleRecording: { visits: doubleVisits, aboveCents: doubleAbove },
    },
  };
}
