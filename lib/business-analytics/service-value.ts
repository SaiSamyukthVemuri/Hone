export type PriceEvidenceClass = "recorded_at_visit" | "online_booking";
export const PRICE_EVIDENCE_CLASSES: readonly PriceEvidenceClass[] = ["recorded_at_visit", "online_booking"];

export type PriceCandidate = { evidence: PriceEvidenceClass; cents: number | null };

export type MissingReason = "no_evidence" | "ambiguous" | "unreadable";
export type VisitPrice =
  | { state: "evidence"; evidence: PriceEvidenceClass; cents: number }
  | { state: "missing"; reason: MissingReason };

/** The price written down when the visit was settled or billed. A payment is money, not a price, and is left out. */
export function pricesRecordedAtVisit(candidates: readonly { source: string; cents: number | null }[]): PriceCandidate[] {
  return candidates.filter((c) => c.source === "settlement_quote").map((c) => ({ evidence: "recorded_at_visit", cents: c.cents }));
}

const isCents = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

export function resolveVisitPrice(
  candidates: readonly PriceCandidate[],
  precedence: readonly PriceEvidenceClass[] = PRICE_EVIDENCE_CLASSES,
): VisitPrice {
  let sawUnreadable = false;
  for (const cls of precedence) {
    const ofClass = candidates.filter((c) => c.evidence === cls);
    if (ofClass.some((c) => !isCents(c.cents))) sawUnreadable = true;
    const amounts = [...new Set(ofClass.filter((c) => isCents(c.cents)).map((c) => c.cents as number))];
    if (amounts.length === 1) return { state: "evidence", evidence: cls, cents: amounts[0] };
    if (amounts.length > 1) return { state: "missing", reason: "ambiguous" };
  }
  return { state: "missing", reason: sawUnreadable ? "unreadable" : "no_evidence" };
}

export type ServiceValueVisit = { appointmentId: string; candidates: readonly PriceCandidate[] };

export type ClassSubtotal = { visits: number; cents: number };
export type ServiceValue = {
  subtotals: Record<PriceEvidenceClass, ClassSubtotal>;
  withEvidenceVisits: number;
  withEvidenceCents: number;
  missingVisits: number;
  missingByReason: Record<MissingReason, number>;
  completedVisits: number;
};

export function resolveVisits(visits: readonly ServiceValueVisit[], precedence?: readonly PriceEvidenceClass[]): Map<string, VisitPrice> {
  const out = new Map<string, VisitPrice>();
  for (const v of visits) if (!out.has(v.appointmentId)) out.set(v.appointmentId, resolveVisitPrice(v.candidates, precedence));
  return out;
}

export function serviceValue(visits: readonly ServiceValueVisit[], precedence?: readonly PriceEvidenceClass[]): ServiceValue {
  const resolved = resolveVisits(visits, precedence);
  const subtotals = Object.fromEntries(PRICE_EVIDENCE_CLASSES.map((c) => [c, { visits: 0, cents: 0 }])) as Record<PriceEvidenceClass, ClassSubtotal>;
  const missingByReason: Record<MissingReason, number> = { no_evidence: 0, ambiguous: 0, unreadable: 0 };
  let missing = 0;
  for (const p of resolved.values()) {
    if (p.state === "evidence") {
      subtotals[p.evidence].visits += 1;
      subtotals[p.evidence].cents += p.cents;
    } else {
      missing += 1;
      missingByReason[p.reason] += 1;
    }
  }
  const withEvidenceVisits = PRICE_EVIDENCE_CLASSES.reduce((n, c) => n + subtotals[c].visits, 0);
  const withEvidenceCents = PRICE_EVIDENCE_CLASSES.reduce((n, c) => n + subtotals[c].cents, 0);
  return { subtotals, withEvidenceVisits, withEvidenceCents, missingVisits: missing, missingByReason, completedVisits: resolved.size };
}
