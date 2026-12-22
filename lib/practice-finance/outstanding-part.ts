import "server-only";

import { loadOutstandingBalances } from "@/lib/billing/outstanding-list";
import { localDateString } from "@/lib/booking/tz";
import { unpaidBalancesEnabled } from "@/lib/rollouts/unpaid-switch";

import type { OutstandingPart } from "./accountant-export";
import type { Who } from "./repository";

const DAY_MS = 86_400_000;
const dayNumber = (localDate: string) => Date.parse(`${localDate}T00:00:00Z`) / DAY_MS;

// Constraint: the list is complete or it is left out with its reason, never shipped short.
export async function readOutstandingPart(who: Who, now: Date): Promise<OutstandingPart> {
  if (!unpaidBalancesEnabled()) return { status: "not_available", reason: "Outstanding balances are not turned on for this studio yet." };
  const load = await loadOutstandingBalances({
    studioId: who.studio.id,
    studioTimezone: who.studio.timezone,
    viewerIsOwner: who.practitioner.role === "owner",
    now,
  }).catch(() => ({ ok: false as const }));
  if (!load.ok) return { status: "not_available", reason: "Outstanding balances couldn't be read when this export was made." };
  if (!load.scanComplete) {
    return { status: "not_available", reason: `Only the ${load.scanned} most recent finished visits could be checked, so the list would be missing older balances.` };
  }
  const today = localDateString(now, who.studio.timezone);
  const rows = load.clients
    .flatMap((c) => c.visits)
    .sort((a, b) => a.endsAt.localeCompare(b.endsAt) || a.appointmentId.localeCompare(b.appointmentId))
    .map((v) => {
      const visitDate = localDateString(new Date(v.endsAt), who.studio.timezone);
      return { visitDate, balanceCents: v.outstandingCents, currency: v.currency, ageDays: dayNumber(today) - dayNumber(visitDate), atCurrentPrice: v.atCurrentPrice, totalCents: v.outstandingCents + v.settledCents, partPaid: v.partPaid, ...(v.tax ? { serviceCents: v.tax.subtotalCents, taxCents: v.tax.taxCents, settledCents: v.settledCents } : {}) };
    });
  return { status: "included", rows, unverifiedVisits: load.unverifiable.length };
}
