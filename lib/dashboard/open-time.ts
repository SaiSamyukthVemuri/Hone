import "server-only";

import { STAFF_BOOKABLE } from "@/lib/booking/staff-services";
import { getAvailabilityDefaults, getBlockouts, getOverridesForRange } from "@/lib/booking/queries";
import { openStretches } from "@/lib/booking/open-time";
import {
  buildDaySlots,
  filterFutureSlots,
  INTERNAL_SLOT_PACKING,
  reservationWindowStartUtc,
  type ReservationRow,
} from "@/lib/booking/slots";
import { addDays, localDateString, localWeekdayDate, utcInstantFromLocal } from "@/lib/booking/tz";
import { resolvePractitionerDayAvailability } from "@/lib/calendar/day-availability";
import { fetchAllRows } from "@/lib/export/paginate";
import { timed } from "@/lib/observability/perf-timing";
import { createClient } from "@/lib/supabase/server";
import type { Studio } from "@/lib/types/database";

import type { RosterScope } from "./roster-scope";
import { DAYS_AHEAD, type DayMinutes } from "./tile-figures";

type OpenTimeStudio = Pick<
  Studio,
  "id" | "timezone" | "buffer_minutes" | "practitioner_capacity_enabled" | "practitioner_capacity_booking_enabled"
>;
type Reservation = ReservationRow & { resource_key: string };
type Hours = Omit<Parameters<typeof resolvePractitionerDayAvailability>[0], "date" | "dayOfWeek" | "practitionerId" | "capacityEnabled">;

export type NoOpenTime = "paused" | "no_services" | "nobody" | "no_hours";
export type OpenDay = DayMinutes & { date: string; works: boolean };
export type OpenTime =
  | { known: true; minutes: number; days: OpenDay[]; firstStart: string | null; worksThisWeek: boolean }
  | { known: false; reason: NoOpenTime };

const nextDays = (today: string) => Array.from({ length: DAYS_AHEAD }, (_, i) => addDays(today, i));

export function openTime(args: {
  timezone: string;
  bufferMinutes: number;
  now: Date;
  hours: Hours;
  blockouts: ReadonlyArray<{ starts_on: string; ends_on: string }>;
  reservations: readonly Reservation[];
  calendars: ReadonlyArray<{ practitionerId: string | null; shortestVisit: number }>;
  dates?: readonly string[];
}): OpenTime {
  const { timezone: tz, now, calendars } = args;
  if (calendars.length === 0) return { known: false, reason: "nobody" };
  const buffer = Math.max(0, args.bufferMinutes);
  const dates = args.dates ?? nextDays(localDateString(now, tz));
  let configured = false;
  let worksThisWeek = false;
  let firstStart: string | null = null;
  const days = dates.map((date) => {
    let works = false;
    const dayStart = utcInstantFromLocal(date, "00:00", tz);
    const closed = args.blockouts.some((b) => b.starts_on <= date && b.ends_on >= date);
    let ms = 0;
    for (const { practitionerId, shortestVisit } of calendars) {
      const { availability } = resolvePractitionerDayAvailability({
        ...args.hours,
        date,
        dayOfWeek: new Date(`${date}T12:00:00Z`).getUTCDay(),
        practitionerId: practitionerId ?? "",
        capacityEnabled: practitionerId !== null,
      });
      if (availability) configured = true;
      if (closed || !availability?.isOpen || !availability.openTime || !availability.closeTime) continue;
      works = worksThisWeek = true;
      const day = {
        dateStr: date,
        tz,
        duration: shortestVisit,
        buffer,
        openTime: availability.openTime,
        closeTime: availability.closeTime,
        reservations: practitionerId === null ? args.reservations : args.reservations.filter((r) => r.resource_key === practitionerId),
      };
      const stretches = openStretches(day, now);
      if (stretches.length === 0) continue;
      ms += stretches.reduce((sum, s) => sum + (s.endMs - s.startMs), 0);
      if (firstStart === null || Date.parse(firstStart) >= dayStart.getTime()) {
        const first = filterFutureSlots(buildDaySlots({ ...day, options: INTERNAL_SLOT_PACKING }), now)[0]?.start;
        if (first && (firstStart === null || first < firstStart)) firstStart = first;
      }
    }
    return { date, works, label: localWeekdayDate(dayStart, tz), minutes: Math.round(ms / 60_000) };
  });
  if (!configured) return { known: false, reason: "no_hours" };
  return { known: true, minutes: days.reduce((sum, d) => sum + d.minutes, 0), days, firstStart, worksThisWeek };
}

export async function loadOpenTime(
  viewer: { readonly id: string; readonly role: string },
  studio: OpenTimeStudio,
  scope: RosterScope,
  now: Date,
  dates: readonly string[] = nextDays(localDateString(now, studio.timezone)),
): Promise<OpenTime | null> {
  // Security: the studio's open time is read for owners only.
  if (viewer.role !== "owner") return null;
  const ownCalendars = studio.practitioner_capacity_enabled === true;
  if (ownCalendars && studio.practitioner_capacity_booking_enabled !== true) return { known: false, reason: "paused" };
  const tz = studio.timezone;
  const start = dates[0]!;
  const last = dates.at(-1)!;
  const buffer = Math.max(0, studio.buffer_minutes ?? 0);
  const supabase = await createClient();
  const from = reservationWindowStartUtc(utcInstantFromLocal(start, "00:00", tz), buffer).toISOString();
  const until = new Date(utcInstantFromLocal(addDays(last, 1), "00:00", tz).getTime() + buffer * 60_000).toISOString();
  const [defaults, overrides, blockouts, services, people, reservations] = await timed("dashboard.tiles-open-time", () =>
    Promise.all([
      getAvailabilityDefaults(studio.id, true),
      getOverridesForRange(studio.id, start, last, true),
      getBlockouts(studio.id, true),
      supabase.from("services").select("id, default_duration_minutes").eq("studio_id", studio.id).or(STAFF_BOOKABLE),
      ownCalendars
        ? supabase
            .from("practitioners")
            .select("id, service_practitioners!inner(service_id)")
            .eq("studio_id", studio.id)
            .eq("active", true)
        : Promise.resolve({ data: [], error: null }),
      fetchAllRows<Reservation & { id: string }>(async (a, b) => {
        const part = await supabase
          .from("studio_calendar_reservations")
          .select("id, starts_at, ends_at, source_kind, source_id, resource_key")
          .eq("studio_id", studio.id)
          .lt("starts_at", until)
          .gt("ends_at", from)
          .order("starts_at", { ascending: true })
          .order("id", { ascending: true })
          .range(a, b);
        if (!Array.isArray(part.data)) throw new Error("Failed to load open time");
        return part;
      }, { rowKey: (r) => r.id }),
    ]),
  );
  if (services.error || people.error || reservations.error || !reservations.data
    || !Array.isArray(services.data) || !Array.isArray(people.data) || services.data.length >= 1000 || people.data.length >= 1000
    || !Array.isArray(defaults) || !Array.isArray(overrides) || !Array.isArray(blockouts)) throw new Error("Failed to load open time");
  const lengths = new Map(((services.data ?? []) as Array<{ id: string; default_duration_minutes: number }>).map((s) => [s.id, s.default_duration_minutes]));
  if (lengths.size === 0) return { known: false, reason: "no_services" };
  // Constraint: the same people the calendar's Find a time offers, who are active and assigned to an active service.
  const calendars = ownCalendars
    ? ((people.data ?? []) as Array<{ id: string; service_practitioners: Array<{ service_id: string }> }>)
        .filter((p) => scope === "everyone" || p.id === viewer.id)
        .map((p) => ({ practitionerId: p.id, visits: p.service_practitioners.flatMap((s) => lengths.get(s.service_id) ?? []) }))
        .filter((p) => p.visits.length > 0)
        .map((p) => ({ practitionerId: p.practitionerId, shortestVisit: Math.min(...p.visits) }))
    : [{ practitionerId: null, shortestVisit: Math.min(...lengths.values()) }];
  return openTime({
    timezone: tz,
    bufferMinutes: buffer,
    now,
    hours: { defaults, overrides },
    blockouts,
    reservations: reservations.data ?? [],
    calendars,
    dates,
  });
}
