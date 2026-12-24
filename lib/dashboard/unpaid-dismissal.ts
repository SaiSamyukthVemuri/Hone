import "server-only";
import type { StoredDismissal } from "./attention-dismissal";
import { unpaidItemKey } from "./attention-identity";
import type { UnpaidAttention } from "./unpaid-attention";

export const unpaidToken = (cents: number): string => `c${Math.max(0, Math.trunc(cents))}`;
export const dismissalTokenOf = (visit: UnpaidAttention | undefined): string | null =>
  visit?.balance.kind === "owed" ? unpaidToken(visit.balance.outstandingCents) : null;
const centsOfToken = (token: string): number | null => (/^c\d{1,12}$/.test(token) ? Number(token.slice(1)) : null);

export function unpaidStaysDismissed(dismissedCents: number, outstandingCents: number): boolean {
  return outstandingCents <= dismissedCents;
}

// Security: the owed amount is compared here, on the server; only the hidden keys are returned.
export function dismissedUnpaidKeys(
  unpaid: ReadonlyArray<UnpaidAttention>,
  dismissals: ReadonlyArray<StoredDismissal>,
): Set<string> {
  const keys = new Set<string>();
  for (const { appointmentId, balance } of unpaid) {
    if (balance.kind !== "owed") continue;
    const key = unpaidItemKey(appointmentId);
    const hidden = dismissals.some((d) => {
      if (d.itemKey !== key) return false;
      const was = centsOfToken(d.instanceToken);
      return was !== null && unpaidStaysDismissed(was, balance.outstandingCents);
    });
    if (hidden) keys.add(key);
  }
  return keys;
}
