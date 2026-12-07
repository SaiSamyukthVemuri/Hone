import type { AttentionIdentity } from "./attention-identity";

export type StoredDismissal = AttentionIdentity & { eventSeq?: number };

export function isDismissed(
  live: AttentionIdentity,
  dismissals: ReadonlyArray<StoredDismissal>,
): boolean {
  if (live.instanceToken === "unstamped") return false;
  return dismissals.some(
    (d) => d.itemKey === live.itemKey && d.instanceToken === live.instanceToken,
  );
}

export function partitionByDismissal<T>(
  items: ReadonlyArray<T>,
  identityOf: (item: T) => AttentionIdentity,
  dismissals: ReadonlyArray<StoredDismissal>,
): { shown: T[]; dismissed: T[] } {
  const shown: T[] = [];
  const dismissed: T[] = [];
  for (const item of items) {
    (isDismissed(identityOf(item), dismissals) ? dismissed : shown).push(item);
  }
  return { shown, dismissed };
}

export function unpaidStaysDismissed(
  dismissedCents: number,
  outstandingCents: number,
): boolean {
  return outstandingCents <= dismissedCents;
}
