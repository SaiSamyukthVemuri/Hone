import {
  DEFAULT_DUPLICATE_SENSITIVITY,
  duplicateHeadline,
  findDuplicatesOf,
  type DuplicateCandidate,
  type DuplicateSensitivity,
} from "@/lib/vendor/freshbos/expense-duplicates";

import { isLive, type ExpenseDraft, type PracticeExpense } from "./expense";

export type ExpenseDuplicateHit = {
  readonly expense: PracticeExpense;
  readonly score: number;
  readonly reasons: readonly string[];
  readonly headline: string;
};

function candidate(e: Pick<PracticeExpense, "incurredOn" | "totalCents" | "currency" | "vendor" | "receiptSha256"> & { id?: string }): DuplicateCandidate {
  return {
    ...(e.id ? { sourceId: e.id } : {}),
    date: e.incurredOn,
    amountMinor: e.totalCents,
    currency: e.currency,
    vendor: e.vendor,
    receiptHashes: e.receiptSha256 ? [e.receiptSha256] : [],
  };
}

export function findExpenseDuplicates(
  draft: ExpenseDraft & { id?: string },
  existing: readonly PracticeExpense[],
  format: { money: (amount: number, currency: string) => string; date: (iso: string) => string },
  sensitivity: DuplicateSensitivity = DEFAULT_DUPLICATE_SENSITIVITY,
): ExpenseDuplicateHit[] {
  const live = existing.filter(isLive);
  const byId = new Map(live.map((e) => [e.id, e]));
  return findDuplicatesOf(candidate(draft), live.map(candidate), sensitivity).flatMap((m) => {
    const e = byId.get(m.sourceId);
    if (!e) return [];
    return [{
      expense: e,
      score: m.score,
      reasons: m.reasons,
      headline: duplicateHeadline({ vendor: e.vendor, date: e.incurredOn, amountMinor: e.totalCents, currency: e.currency }, format),
    }];
  });
}
