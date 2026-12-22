import "server-only";

import { localDateString } from "@/lib/booking/tz";
import { loadUnpaidAttention } from "@/lib/dashboard/unpaid-attention";
import { dashboardUnpaidEnabled } from "@/lib/dashboard/unpaid-gate";
import { createClient } from "@/lib/supabase/server";

import { limited } from "./limited";
import type { OutstandingRead, OwedVisit } from "./outstanding";
import type { Who } from "./repository";

// Constraint: older finished visits are not checked, and the page says so with this number and a date.
export const MOST_FINISHED_VISITS = 6000;
// Constraint: one unpaid read lists at most 200 balances, so a window stays below that.
const VISITS_IN_A_WINDOW = 160;
const WINDOWS_AT_ONCE = 3;
const PAGE = 1000;
const DAY = 86_400_000;

type FinishedVisit = { readonly id: string; readonly starts_at: string; readonly ends_at: string };
type Window = { readonly now: Date; readonly windowDays: number | null };

const endOf = (v: FinishedVisit) => Date.parse(v.ends_at);

async function finishedVisits(studioId: string, now: Date): Promise<{ readonly rows: readonly FinishedVisit[]; readonly older: boolean } | null> {
  const db = await createClient();
  const rows: FinishedVisit[] = [];
  while (rows.length <= MOST_FINISHED_VISITS) {
    const page = await db.from("appointments").select("id, starts_at, ends_at").eq("studio_id", studioId).eq("status", "completed").lte("ends_at", now.toISOString())
      .order("ends_at", { ascending: false }).order("id").range(rows.length, rows.length + PAGE - 1);
    if (page.error) return null;
    const found = (page.data ?? []) as FinishedVisit[];
    rows.push(...found);
    if (found.length < PAGE) break;
  }
  return { rows: rows.slice(0, MOST_FINISHED_VISITS), older: rows.length > MOST_FINISHED_VISITS };
}

// Constraint: windows touch and never overlap, so a visit is read once, and visits that end together stay together.
function windowsOver(rows: readonly FinishedVisit[], now: Date, older: boolean): Window[] {
  const windows: Window[] = [];
  let top = now.getTime();
  for (let first = 0; first < rows.length;) {
    let last = Math.min(first + VISITS_IN_A_WINDOW, rows.length) - 1;
    while (last + 1 < rows.length && endOf(rows[last + 1]!) === endOf(rows[last]!)) last += 1;
    const bottom = endOf(rows[last]!);
    windows.push({ now: new Date(top), windowDays: last === rows.length - 1 && !older ? null : (top - bottom) / DAY });
    top = bottom - 1;
    first = last + 1;
  }
  return windows;
}

export async function loadOutstanding(who: Who, currency: string, now: Date = new Date()): Promise<OutstandingRead> {
  // Security: balances are owner-only, so this refuses before any read.
  if (who.practitioner.role !== "owner") return { status: "failed" };
  if (!dashboardUnpaidEnabled()) return { status: "off" };
  try {
    return await readBalances(who, currency.toLowerCase(), now);
  } catch {
    return { status: "failed" };
  }
}

async function readBalances(who: Who, currency: string, now: Date): Promise<OutstandingRead> {
  const { id: studioId, timezone } = who.studio;
  const finished = await finishedVisits(studioId, now);
  if (!finished) return { status: "failed" };
  const { rows, older } = finished;
  const dateOf = (instant: string) => localDateString(new Date(instant), timezone);
  const startOf = new Map(rows.map((r) => [r.id, r.starts_at]));
  const slot = limited(WINDOWS_AT_ONCE);
  const reads = await Promise.all(windowsOver(rows, now, older).map((w) => slot(() => loadUnpaidAttention({ studioId, studioTimezone: timezone, viewerIsOwner: true, ...w }))));

  const visits: OwedVisit[] = [];
  let unchecked = 0, complete = !older;
  for (const read of reads) {
    if (!read.ok) return { status: "failed" };
    if (read.notReturned > 0) complete = false;
    unchecked += read.unlisted;
    for (const i of read.items) {
      if (i.balance.kind !== "owed" || i.balance.currency !== currency) unchecked += 1;
      else visits.push({ appointmentId: i.appointmentId, clientId: i.clientId, client: i.clientName, date: dateOf(startOf.get(i.appointmentId) ?? i.endsAt), owedCents: i.balance.outstandingCents, paidCents: null });
    }
  }
  return { status: "ok", visits, unchecked, complete, ...(older ? { limit: { checked: rows.length, since: dateOf(rows.at(-1)!.starts_at) } } : {}) };
}
