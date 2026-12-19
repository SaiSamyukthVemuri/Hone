import type { Statement, StatementBucket } from "@/lib/finance/statement";
import type { YearMonth } from "@/lib/finance/statement-period";

export type MonthRevenue = {
  readonly month: YearMonth;
  readonly grossCollectedCents: number;
  readonly refundsCents: number;
  readonly netCollectedCents: number;
  readonly waivedCents: number;
  readonly unresolvedCount: number;
  readonly taxCollectedCents: number | null;
  readonly visits: number;
  readonly treatmentMinutes: number | null;
  readonly byPractitioner: ReadonlyArray<{ readonly name: string; readonly netCollectedCents: number }>;
};

function bucketRevenue(b: StatementBucket) {
  const fullyRefunded = b.kinds.refunded_card_session.cents + b.kinds.refunded_card_fee.cents;
  const partial = b.kinds.refunded_partial.cents;
  return {
    grossCollectedCents: b.collectedCents + fullyRefunded,
    refundsCents: fullyRefunded + partial,
    netCollectedCents: b.collectedCents - partial,
    waivedCents: b.kinds.waived.cents,
    unresolvedCount: b.kinds.unresolved.count + b.kinds.unreadable.count,
  };
}

// Constraint: fully refunded card payments are already outside collectedCents; subtract partials only.
export function monthRevenueFromStatement(input: {
  month: YearMonth;
  statement: Statement;
  practitionerNames: Record<string, string>;
  visitMinutes: ReadonlyArray<number | null>;
  taxCollectedCents?: number | null;
}): MonthRevenue {
  const all = bucketRevenue(input.statement.all);
  const minutes = input.visitMinutes.every((m) => typeof m === "number")
    ? (input.visitMinutes as number[]).reduce((a, b) => a + b, 0)
    : null;
  return {
    month: input.month,
    ...all,
    taxCollectedCents: input.taxCollectedCents ?? null,
    visits: input.statement.visits.length,
    treatmentMinutes: minutes,
    byPractitioner: input.statement.byPractitioner.map((p) => ({
      name: p.practitionerId ? input.practitionerNames[p.practitionerId] ?? "Practitioner" : "Unassigned",
      netCollectedCents: bucketRevenue(p.bucket).netCollectedCents,
    })),
  };
}
