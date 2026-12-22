import "server-only";

import { localDateString } from "@/lib/booking/tz";
import { loadUnpaidAttention } from "@/lib/dashboard/unpaid-attention";
import { dashboardUnpaidEnabled } from "@/lib/dashboard/unpaid-gate";

import type { OutstandingRead, OwedVisit } from "./outstanding";
import type { Who } from "./repository";

export async function loadOutstanding(who: Who, currency: string, now: Date = new Date()): Promise<OutstandingRead> {
  // Security: balances are owner-only, so this refuses before any read.
  if (who.practitioner.role !== "owner") return { status: "failed" };
  if (!dashboardUnpaidEnabled()) return { status: "off" };
  const { id: studioId, timezone } = who.studio;
  const read = await loadUnpaidAttention({ studioId, studioTimezone: timezone, viewerIsOwner: true, now, windowDays: null }).catch(() => ({ ok: false as const }));
  if (!read.ok) return { status: "failed" };
  const visits = read.items.flatMap((i): OwedVisit[] => (i.balance.kind === "owed" && i.balance.currency === currency.toLowerCase()
    ? [{ appointmentId: i.appointmentId, clientId: i.clientId, client: i.clientName, date: localDateString(new Date(i.endsAt), timezone), owedCents: i.balance.outstandingCents, paidCents: null }]
    : []));
  return { status: "ok", visits, unchecked: read.unlisted + read.items.length - visits.length, complete: read.notReturned === 0 };
}
