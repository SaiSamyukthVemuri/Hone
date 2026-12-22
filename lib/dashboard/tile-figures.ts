import "server-only";

import { getAppointmentsForRange } from "@/lib/booking/queries";
import { addDays, localDateString, localWeekdayDate, utcInstantFromLocal } from "@/lib/booking/tz";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { loadNoNextBooking, loadOverview } from "@/lib/business-analytics/server/overview-read";
import type { Change } from "@/lib/business-analytics/money-metrics";
import { computeTimeInsights, insightPeriod, type InsightAppointment } from "@/lib/calendar/time-insights";
import { timed } from "@/lib/observability/perf-timing";
import type { Studio } from "@/lib/types/database";

import { rosterInsightSelection, type RosterScope } from "./roster-scope";

export const MONEY_TILE_DAYS = 30;
export const BOOKED_TILE_DAYS = 7;
const CROSSING_LOOKBACK_MS = 24 * 60 * 60 * 1000;

type Viewer = { readonly role: string };
type TileStudio = Pick<Studio, "id" | "timezone">;
type PeriodFigure = { value: number; changeBp: number | null; days: number[] };

export type PeriodTiles = {
  collected: PeriodFigure | null;
  visits: PeriodFigure | null;
  collectedHref: string;
  visitsHref: string;
};
export type BookedTile = { minutes: number; days: Array<{ label: string; minutes: number }> };

export function changeBp(change: Change): number | null {
  return change.kind === "percent" ? Math.round(change.percent * 100) : null;
}

export async function loadPeriodTiles(practitioner: Viewer, studio: TileStudio, now: Date): Promise<PeriodTiles | null> {
  // Security: studio money and studio totals are read for owners only.
  if (practitioner.role !== "owner") return null;
  const to = localDateString(now, studio.timezone);
  const raw = { period: "custom", from: addDays(to, 1 - MONEY_TILE_DAYS), to };
  const jurisdiction = await getStudioPaymentJurisdiction(studio.id);
  const currency = jurisdiction.ok ? jurisdiction.jurisdiction.currency : null;
  const read = await timed("dashboard.tiles-period", () => loadOverview(practitioner, studio, currency, raw, { strict: false, names: false, appointmentReads: "period_only" }, now));
  if (read.access !== "granted" || !read.ok) return null;
  const { collected, completedVisits, series } = read.view;
  const points = series.available ? series.value.points : [];
  const query = new URLSearchParams(raw).toString();
  return {
    collected: collected.available
      ? { value: collected.value.headlineCents, changeBp: changeBp(collected.value.change), days: points.map((p) => p.collectedCents) }
      : null,
    visits: completedVisits.available
      ? { value: completedVisits.value.count, changeBp: changeBp(completedVisits.value.change), days: points.map((p) => p.completedVisits) }
      : null,
    collectedHref: `/financials/analytics?${query}`,
    visitsHref: `/financials/analytics?${query}&series=visits`,
  };
}

export async function loadNoNextBookingTile(practitioner: Viewer, studio: TileStudio, now: Date): Promise<number | null> {
  // Security: a studio-wide client count is read for owners only.
  if (practitioner.role !== "owner") return null;
  const read = await timed("dashboard.tiles-no-next", () => loadNoNextBooking(practitioner, studio, now));
  return read.access === "granted" && read.figure.available ? read.figure.value.count : null;
}

export function bookedTile(args: { appointments: readonly InsightAppointment[]; today: string; timezone: string; scope: RosterScope; viewerId: string }): BookedTile {
  const selection = rosterInsightSelection(args.scope, args.viewerId);
  const starts = Array.from({ length: BOOKED_TILE_DAYS + 1 }, (_, i) => utcInstantFromLocal(addDays(args.today, i), "00:00", args.timezone));
  const minutes = (from: Date, to: Date) => computeTimeInsights({ appointments: args.appointments, period: insightPeriod(from, to), selection }).minutes;
  return {
    minutes: minutes(starts[0]!, starts[BOOKED_TILE_DAYS]!),
    days: starts.slice(0, -1).map((start, i) => ({ label: localWeekdayDate(start, args.timezone), minutes: minutes(start, starts[i + 1]!) })),
  };
}

export async function loadBookedTile(practitioner: Viewer & { id: string }, studio: TileStudio, scope: RosterScope, now: Date): Promise<BookedTile> {
  const today = localDateString(now, studio.timezone);
  const start = utcInstantFromLocal(today, "00:00", studio.timezone);
  const end = utcInstantFromLocal(addDays(today, BOOKED_TILE_DAYS), "00:00", studio.timezone);
  const appointments = await timed("dashboard.tiles-booked", () => getAppointmentsForRange(studio.id, new Date(start.getTime() - CROSSING_LOOKBACK_MS).toISOString(), end.toISOString()));
  return bookedTile({
    appointments,
    today,
    timezone: studio.timezone,
    // Security: a practitioner's tile counts their own bookings only.
    scope: practitioner.role === "owner" ? scope : "mine",
    viewerId: practitioner.id,
  });
}
