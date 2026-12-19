import { STATEMENT_KINDS, type Statement, type StatementBucket, type StatementKind } from "@/lib/finance/statement";
import type { PracticeExpense } from "@/lib/practice-finance/expense";

let n = 0;
export function expense(over: Partial<PracticeExpense> = {}): PracticeExpense {
  n += 1;
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, studioId: "studio-a", incurredOn: "2026-11-10", vendor: "Dectro",
    categoryKey: "probes", totalCents: 11300, taxCents: 1300, taxRecoverable: true, businessUsePercent: 100, currency: "CAD",
    paymentMethod: "card", notes: null, receiptId: null, receiptSha256: null, recurringTemplateId: null, voidedAt: null, createdAt: "2026-11-10T12:00:00Z",
    ...over,
  };
}

export function bucket(cents: Partial<Record<StatementKind, number>>, counts: Partial<Record<StatementKind, number>> = {}): StatementBucket {
  const kinds = {} as StatementBucket["kinds"];
  for (const k of STATEMENT_KINDS) kinds[k] = { count: counts[k] ?? (cents[k] ? 1 : 0), cents: cents[k] ?? 0 };
  const collected = (["collected_card_session", "collected_card_fee", "collected_cash", "collected_e_transfer", "collected_other_external"] as const).reduce((a, k) => a + (cents[k] ?? 0), 0);
  return { kinds, collectedCents: collected, rows: 0 };
}

export function statement(all: StatementBucket, visits = 0): Statement {
  return {
    currency: "cad", all, byPractitioner: [{ practitionerId: "p1", bucket: all }],
    visits: Array.from({ length: visits }, (_, i) => ({ appointmentId: `a${i}`, startsAt: "2026-11-01T15:00:00Z", practitionerId: "p1", lines: [] })),
    reconciliation: { rowsIn: 0, rowsClassified: 0, rowsWithoutAppointment: 0 },
  };
}
