import "server-only";

import type { PartPaid } from "@/lib/billing/part-paid";
import type { RecordedTax } from "@/lib/billing/tax/recorded-sale-tax";
import { createClient } from "@/lib/supabase/server";
import {
  FINISHED_VISIT_SELECT,
  evaluateFinishedVisits,
  type FinishedVisitOutcome,
  type FinishedVisitRow,
} from "@/lib/dashboard/unpaid-attention";

export const OUTSTANDING_SCAN_BATCH = 600;
export const OUTSTANDING_SCAN_LIMIT = 6000;
export const OUTSTANDING_PAGE_SIZE = 50;

export type OutstandingVisit = { appointmentId: string; endsAt: string; outstandingCents: number; currency: string; atCurrentPrice: boolean; tax: RecordedTax | null; settledCents: number; partPaid: PartPaid | null; unconfirmedCents: number; secondPaymentBlocked: boolean };

export type OutstandingClient = {
  clientId: string;
  clientName: string;
  totals: Array<{ currency: string; cents: number }>;
  oldestEndsAt: string;
  visits: OutstandingVisit[];
};

export type NotCountedReason = Extract<FinishedVisitOutcome["balance"], { kind: "unverifiable" }>["reason"];
export type UnverifiableVisit = { appointmentId: string; clientId: string; clientName: string; endsAt: string; reason: NotCountedReason };

export type OutstandingLoad =
  | { ok: false }
  | { ok: true; clients: OutstandingClient[]; unverifiable: UnverifiableVisit[]; scanned: number; scanComplete: boolean };

export async function loadOutstandingBalances(opts: {
  studioId: string;
  studioTimezone: string;
  viewerIsOwner: boolean;
  now: Date;
  scanLimit?: number;
}): Promise<OutstandingLoad> {
  if (!opts.viewerIsOwner) return { ok: false };
  const supabase = await createClient();
  const nowIso = opts.now.toISOString();
  const limit = opts.scanLimit ?? OUTSTANDING_SCAN_LIMIT;

  const seen = new Set<string>();
  const outcomes: FinishedVisitOutcome[] = [];
  let cursor: { endsAt: string; id: string } | null = null;
  let scanComplete = false;
  while (seen.size < limit) {
    const base = supabase
      .from("appointments")
      .select(FINISHED_VISIT_SELECT)
      .eq("studio_id", opts.studioId)
      .eq("status", "completed");
    const after = cursor
      ? base.or(`ends_at.lt."${cursor.endsAt}",and(ends_at.eq."${cursor.endsAt}",id.lt."${cursor.id}")`)
      : base.lte("ends_at", nowIso);
    const { data, error } = await after
      .order("ends_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(OUTSTANDING_SCAN_BATCH);
    if (error) return { ok: false };
    const rows = (data ?? []) as unknown as FinishedVisitRow[];
    const fresh = rows.filter((r) => !seen.has(r.id)).slice(0, limit - seen.size);
    if (fresh.length === 0) {
      scanComplete = rows.length < OUTSTANDING_SCAN_BATCH;
      break;
    }
    for (const r of fresh) seen.add(r.id);
    const evaluated = await evaluateFinishedVisits(supabase, { studioId: opts.studioId, studioTimezone: opts.studioTimezone, nowIso }, fresh);
    if (!evaluated.ok) return { ok: false };
    outcomes.push(...evaluated.outcomes);
    if (rows.length < OUTSTANDING_SCAN_BATCH) {
      scanComplete = seen.size < limit || rows.every((r) => seen.has(r.id));
      break;
    }
    const last = rows[rows.length - 1];
    cursor = { endsAt: last.ends_at, id: last.id };
  }

  return { ok: true, ...groupOutstanding(outcomes), scanned: seen.size, scanComplete };
}

export function groupOutstanding(outcomes: ReadonlyArray<FinishedVisitOutcome>): {
  clients: OutstandingClient[];
  unverifiable: UnverifiableVisit[];
} {
  const byClient = new Map<string, OutstandingClient>();
  const unverifiable: UnverifiableVisit[] = [];
  for (const o of outcomes) {
    if (o.balance.kind === "unverifiable") {
      unverifiable.push({ appointmentId: o.visit.id, clientId: o.clientId, clientName: o.clientName, endsAt: o.visit.ends_at, reason: o.balance.reason });
      continue;
    }
    const owed = o.balance;
    const row = byClient.get(o.clientId) ?? { clientId: o.clientId, clientName: o.clientName, totals: [], oldestEndsAt: o.visit.ends_at, visits: [] };
    row.visits.push({ appointmentId: o.visit.id, endsAt: o.visit.ends_at, outstandingCents: owed.outstandingCents, currency: owed.currency, atCurrentPrice: o.atCurrentPrice, tax: o.tax, settledCents: o.settledCents, partPaid: o.partPaid, unconfirmedCents: o.unconfirmedCents, secondPaymentBlocked: o.secondPaymentBlocked });
    const total = row.totals.find((t) => t.currency === owed.currency);
    if (total) total.cents += owed.outstandingCents;
    else row.totals.push({ currency: owed.currency, cents: owed.outstandingCents });
    if (o.visit.ends_at < row.oldestEndsAt) row.oldestEndsAt = o.visit.ends_at;
    byClient.set(o.clientId, row);
  }
  const largest = (c: OutstandingClient) => Math.max(...c.totals.map((t) => t.cents));
  const clients = [...byClient.values()];
  for (const c of clients) c.visits.sort((a, b) => a.endsAt.localeCompare(b.endsAt) || a.appointmentId.localeCompare(b.appointmentId));
  clients.sort((a, b) => largest(b) - largest(a) || a.oldestEndsAt.localeCompare(b.oldestEndsAt) || a.clientId.localeCompare(b.clientId));
  unverifiable.sort((a, b) => a.endsAt.localeCompare(b.endsAt) || a.appointmentId.localeCompare(b.appointmentId));
  return { clients, unverifiable };
}

export function pageOf<T>(rows: ReadonlyArray<T>, requested: number, size = OUTSTANDING_PAGE_SIZE): { rows: T[]; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const page = Math.min(Math.max(1, Math.floor(Number.isFinite(requested) ? requested : 1)), pages);
  return { rows: rows.slice((page - 1) * size, page * size), page, pages };
}
