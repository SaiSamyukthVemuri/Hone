import type { SupabaseClient } from "@supabase/supabase-js";
import {
  loadScopedAvailability,
  type EffectiveDay,
  type EffectiveOverride,
} from "./practitioner-availability";
import { addDays, localDateString, localMinutesSinceMidnight, localTimeString, todayInTz, utcInstantFromLocal } from "./tz";

export type AvailabilityConflict = { startsAt: string; endsAt: string };

export const AVAILABILITY_CONFLICT_HORIZON_DAYS = 90;

const PAGE_SIZE = 1000;

type AppointmentInterval = { starts_at: string; ends_at: string };

export function appointmentsOutsideHours(args: {
  appointments: ReadonlyArray<AppointmentInterval>;
  week: ReadonlyArray<EffectiveDay>;
  overrides: ReadonlyArray<EffectiveOverride>;
  timezone: string;
}): AvailabilityConflict[] {
  const byDate = new Map(args.overrides.map((o) => [o.effective_date, o]));
  const out: AvailabilityConflict[] = [];
  for (const appt of args.appointments) {
    const start = new Date(appt.starts_at);
    const end = new Date(appt.ends_at);
    const date = localDateString(start, args.timezone);
    const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
    const window = byDate.get(date) ?? args.week[dow];
    let outside = true;
    if (window && window.is_open && window.open_time && window.close_time) {
      const startMin = localMinutesSinceMidnight(localTimeString(start, args.timezone));
      const endMin = localMinutesSinceMidnight(localTimeString(end, args.timezone));
      outside =
        localDateString(end, args.timezone) !== date ||
        startMin < localMinutesSinceMidnight(window.open_time) ||
        endMin > localMinutesSinceMidnight(window.close_time);
    }
    if (outside) out.push({ startsAt: appt.starts_at, endsAt: appt.ends_at });
  }
  return out.sort((a, b) => (a.startsAt < b.startsAt ? -1 : 1));
}

export async function findPractitionerAvailabilityConflicts(
  client: SupabaseClient,
  studio: { id: string; timezone: string },
  practitionerId: string,
): Promise<AvailabilityConflict[]> {
  const today = todayInTz(studio.timezone);
  const until = addDays(today, AVAILABILITY_CONFLICT_HORIZON_DAYS);
  const cutoff = utcInstantFromLocal(addDays(until, 1), "00:00", studio.timezone).toISOString();
  const nowIso = new Date().toISOString();
  const readAppointments = async (): Promise<AppointmentInterval[]> => {
    const rows: AppointmentInterval[] = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      const page = await client
        .from("appointments")
        .select("starts_at, ends_at")
        .eq("studio_id", studio.id)
        .eq("practitioner_id", practitionerId)
        .eq("status", "confirmed")
        .gte("starts_at", nowIso)
        .lt("starts_at", cutoff)
        .order("starts_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, from + PAGE_SIZE - 1);
      if (page.error) throw new Error("availability_conflict_read_failed");
      const data = (page.data ?? []) as AppointmentInterval[];
      rows.push(...data);
      if (data.length < PAGE_SIZE) return rows;
    }
  };
  const [{ week, overrides }, appointments] = await Promise.all([
    loadScopedAvailability(
      client,
      studio.id,
      { kind: "practitioner", practitionerId },
      today,
      until,
    ),
    readAppointments(),
  ]);
  return appointmentsOutsideHours({
    appointments,
    week,
    overrides,
    timezone: studio.timezone,
  });
}
