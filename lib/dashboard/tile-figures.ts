import "server-only";

import { getAppointmentsForRange, type AppointmentWithPractitionerColor } from "@/lib/booking/queries";
import { addDays, localDateString, localWeekdayDate, utcInstantFromLocal } from "@/lib/booking/tz";
import { computeTimeInsights, insightPeriod } from "@/lib/calendar/time-insights";
import { timed } from "@/lib/observability/perf-timing";
import type { Studio } from "@/lib/types/database";

import { rosterInsightSelection, rosterVisits, type RosterScope } from "./roster-scope";

export const DAYS_AHEAD = 7;
const CROSSING_LOOKBACK_MS = 24 * 60 * 60 * 1000;

type Viewer = { readonly id: string; readonly role: string };
type TileStudio = Pick<Studio, "id" | "timezone">;
type Visit = Pick<AppointmentWithPractitionerColor, "id" | "status" | "starts_at" | "ends_at" | "duration_minutes" | "practitioner_id" | "practitioner"> & {
  service: { name: string } | null;
};

export type DayMinutes = { label: string; minutes: number };
export type TodayTile = { total: number; completed: number; remaining: number; noShows: number; toFinish: number };
export type NextVisitTile = { id: string; startsAt: string; service: string | null; minutes: number };
export type HoursTile = { minutes: number; days: DayMinutes[] };
export type DaysAhead = { today: TodayTile; next: NextVisitTile | null; hours: HoursTile };

export function daysAhead(args: { visits: readonly Visit[]; now: Date; timezone: string; scope: RosterScope; viewerId: string }): DaysAhead {
  const { now, timezone } = args;
  const today = localDateString(now, timezone);
  const starts = Array.from({ length: DAYS_AHEAD + 1 }, (_, i) => utcInstantFromLocal(addDays(today, i), "00:00", timezone));
  const nowMs = now.getTime();
  const startOf = (v: Visit) => Date.parse(v.starts_at);
  const mine = rosterVisits(args.visits, args.scope, args.viewerId);
  const todays = mine.filter((v) => startOf(v) >= starts[0]!.getTime() && startOf(v) < starts[1]!.getTime());
  const open = todays.filter((v) => v.status === "confirmed");
  const remaining = open.filter((v) => Date.parse(v.ends_at) > nowMs).length;
  const next = mine.filter((v) => v.status === "confirmed" && startOf(v) > nowMs).sort((a, b) => startOf(a) - startOf(b))[0];
  const selection = rosterInsightSelection(args.scope, args.viewerId);
  const minutes = (from: Date, to: Date) => computeTimeInsights({ appointments: args.visits, period: insightPeriod(from, to), selection }).minutes;
  return {
    today: {
      total: todays.length,
      completed: todays.filter((v) => v.status === "completed").length,
      remaining,
      noShows: todays.filter((v) => v.status === "no_show").length,
      toFinish: open.length - remaining,
    },
    next: next ? { id: next.id, startsAt: next.starts_at, service: next.service?.name ?? null, minutes: next.duration_minutes } : null,
    hours: {
      minutes: minutes(starts[0]!, starts[DAYS_AHEAD]!),
      days: starts.slice(0, -1).map((start, i) => ({ label: localWeekdayDate(start, timezone), minutes: minutes(start, starts[i + 1]!) })),
    },
  };
}

export async function loadDaysAhead(viewer: Viewer, studio: TileStudio, scope: RosterScope, now: Date): Promise<DaysAhead> {
  const today = localDateString(now, studio.timezone);
  const start = utcInstantFromLocal(today, "00:00", studio.timezone);
  const end = utcInstantFromLocal(addDays(today, DAYS_AHEAD), "00:00", studio.timezone);
  const visits = await timed("dashboard.tiles-days-ahead", () =>
    getAppointmentsForRange(studio.id, new Date(start.getTime() - CROSSING_LOOKBACK_MS).toISOString(), end.toISOString()));
  return daysAhead({
    visits,
    now,
    timezone: studio.timezone,
    // Security: a practitioner's tiles count their own visits only.
    scope: viewer.role === "owner" ? scope : "mine",
    viewerId: viewer.id,
  });
}
