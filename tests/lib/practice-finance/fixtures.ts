import type { PracticeExpense } from "@/lib/practice-finance/expense";

let n = 0;
export function expense(over: Partial<PracticeExpense> = {}): PracticeExpense {
  n += 1;
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, studioId: "studio-a", incurredOn: "2026-11-10", vendor: "Dectro",
    categoryKey: "probes", totalCents: 11300, taxCents: 1300, taxRecoverable: true, businessUsePercent: 100, currency: "CAD",
    paymentMethod: "card", notes: null, description: null, lines: null, importBatchId: null, receiptReference: null, receiptId: null, receiptSha256: null, recurringTemplateId: null, voidedAt: null, createdAt: "2026-11-10T12:00:00Z",
    ...over,
  };
}

