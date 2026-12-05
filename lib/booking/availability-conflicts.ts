import type { SupabaseClient } from "@supabase/supabase-js";
import {
  loadScopedAvailability,
  type EffectiveDay,
  type EffectiveOverride,
} from "./practitioner-availability";
import { addDays, localDateString, localMinutesSinceMidnight, localTimeString, todayInTz } from "./tz";

// HON-48 item 4: after a practitioner's hours, day off or one-off change is
// saved, list that practitioner's upcoming appointments that now fall outside
// their hours. This is READ-ONLY: the appointments stay exactly as booked. They
// are never moved or cancelled here; the person who changed the hours decides.
//
// The hours come from the same saved rows and the same precedence every reader
// uses (personal date override, else studio date override, else personal
// weekday, else studio weekday): loadScopedAvailability + the shared
// computeEffective* helpers that Calendar Day also uses.
//
// Only the time interval is returned: no client, service or note.

export type AvailabilityConflict = { startsAt: string; endsAt: string };

export const AVAILABILITY_CONFLICT_HORIZON_DAYS = 90;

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
    // The weekday is intrinsic to the local date (see lib/booking/slots.ts).
    const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
    const window = byDate.get(date) ?? args.week[dow];
    let outside = true;
    if (window && window.is_open && window.open_time && window.close_time) {
      const startMin = localMinutesSinceMidnight(localTimeString(start, args.timezone));
      const endMin = startMin + Math.round((end.getTime() - start.getTime()) / 60000);
      outside =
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
  const [{ week, overrides }, appts] = await Promise.all([
    loadScopedAvailability(
      client,
      studio.id,
      { kind: "practitioner", practitionerId },
      today,
      until,
    ),
    client
      .from("appointments")
      .select("starts_at, ends_at")
      .eq("studio_id", studio.id)
      .eq("practitioner_id", practitionerId)
      .eq("status", "confirmed")
      .gte("starts_at", new Date().toISOString())
      .lt("starts_at", `${addDays(until, 1)}T12:00:00Z`)
      .order("starts_at", { ascending: true })
      .limit(200),
  ]);
  if (appts.error) throw new Error("availability_conflict_read_failed");
  return appointmentsOutsideHours({
    appointments: (appts.data ?? []) as AppointmentInterval[],
    week,
    overrides,
    timezone: studio.timezone,
  });
}
