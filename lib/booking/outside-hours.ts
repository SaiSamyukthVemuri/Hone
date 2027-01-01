import type { SupabaseClient } from "@supabase/supabase-js";
import { clientDisplayName } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import type { Studio } from "@/lib/types/database";
import {
  computeEffectiveOverrides,
  computeEffectiveWeek,
  startAvailabilityRange,
  type EffectiveDay,
  type EffectiveOverride,
} from "./practitioner-availability";
import {
  formatTimeForStudio,
  localDateString,
  localDayOfWeek,
  localLongDate,
  localMinutesSinceMidnight,
  localTimeString,
  localWeekdayDate,
  resolveTimeFormat,
  todayInTz,
} from "./tz";

export type OutsideHoursVisit = { id: string; when: string; client: string; practitioner: string | null };
export type OutsideHoursCheck = { checked: true; visits: OutsideHoursVisit[] } | { checked: false };
export type SavedHoursResult = { ok: true; outsideHours?: OutsideHoursCheck } | { ok: false; error: string };

type StudioClock = Pick<Studio, "id" | "timezone" | "practitioner_capacity_enabled" | "time_format_preference">;
type Hours = { week: EffectiveDay[]; overrides: EffectiveOverride[] };
type BookedVisit = {
  id: string;
  starts_at: string;
  ends_at: string;
  practitioner_id: string | null;
  client: { name: string | null; preferred_name?: string | null } | null;
  practitioner: { display_name: string | null } | null;
};

const PAGE_SIZE = 500;

function isOutside(visit: BookedVisit, hours: Hours, tz: string): boolean {
  const start = new Date(visit.starts_at);
  const end = new Date(visit.ends_at);
  const date = localDateString(start, tz);
  const window = hours.overrides.find((o) => o.effective_date === date) ?? hours.week[localDayOfWeek(start, tz)];
  if (!window.is_open || !window.open_time || !window.close_time) return true;
  const minutes = (d: Date) => localMinutesSinceMidnight(localTimeString(d, tz));
  return (
    localDateString(end, tz) !== date ||
    minutes(start) < localMinutesSinceMidnight(window.open_time) ||
    minutes(end) > localMinutesSinceMidnight(window.close_time)
  );
}

async function readUpcomingVisits(client: SupabaseClient, studioId: string, practitionerId: string | null): Promise<BookedVisit[]> {
  const nowIso = new Date().toISOString();
  const visits: BookedVisit[] = [];
  for (;;) {
    const { data, error } = await readWithPreferredName((withPreferred) => {
      const confirmed = client
        .from("appointments")
        .select(
          `id, starts_at, ends_at, practitioner_id, client:clients(${preferredNameColumn(withPreferred)}name), practitioner:practitioners!appointments_practitioner_same_studio_fk(display_name)`,
        )
        .eq("studio_id", studioId)
        .eq("status", "confirmed")
        .gt("starts_at", nowIso);
      const scoped = practitionerId ? confirmed.eq("practitioner_id", practitionerId) : confirmed;
      return scoped.order("starts_at").order("id").range(visits.length, visits.length + PAGE_SIZE - 1);
    });
    if (error) throw new Error("outside_hours_visits_read_failed");
    const page = (data ?? []) as unknown as BookedVisit[];
    visits.push(...page);
    if (page.length < PAGE_SIZE) break;
  }
  return visits.sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
}

async function findOutsideHours(client: SupabaseClient, studio: StudioClock, practitionerId: string | null): Promise<OutsideHoursVisit[]> {
  const tz = studio.timezone;
  const visits = await readUpcomingVisits(client, studio.id, practitionerId);
  if (visits.length === 0) return [];

  const lastDate = localDateString(new Date(visits[visits.length - 1].starts_at), tz);
  const range = startAvailabilityRange(client, studio.id, todayInTz(tz), lastDate);
  const ownerOfHours = (v: BookedVisit) => (studio.practitioner_capacity_enabled === true ? v.practitioner_id : null);
  const hoursFor = async (id: string | null): Promise<Hours> => {
    if (id) return range.forPractitioner(id);
    const { week, overrides } = await range.studio;
    return { week: computeEffectiveWeek(week, null), overrides: computeEffectiveOverrides(overrides, null) };
  };
  const hours = new Map(
    await Promise.all([...new Set(visits.map(ownerOfHours))].map(async (id) => [id, await hoursFor(id)] as const)),
  );

  const format = resolveTimeFormat(studio);
  const thisYear = todayInTz(tz).slice(0, 4);
  return visits
    .filter((v) => isOutside(v, hours.get(ownerOfHours(v))!, tz))
    .map((v) => {
      const start = new Date(v.starts_at);
      const day = localDateString(start, tz).startsWith(thisYear) ? localWeekdayDate(start, tz) : localLongDate(start, tz);
      return {
        id: v.id,
        when: `${day}, ${formatTimeForStudio(start, tz, format)} to ${formatTimeForStudio(new Date(v.ends_at), tz, format)}`,
        client: clientDisplayName(v.client ?? {}) || "Client",
        practitioner: practitionerId === null ? (v.practitioner?.display_name ?? null) : null,
      };
    });
}

// Constraint: the hours are already saved, so this never throws and never reports a failed read as "no visits".
export async function checkOutsideHours(
  client: SupabaseClient | Promise<SupabaseClient>,
  studio: StudioClock,
  practitionerId: string | null,
): Promise<OutsideHoursCheck> {
  try {
    return { checked: true, visits: await findOutsideHours(await client, studio, practitionerId) };
  } catch {
    console.error("outside_hours_check_failed");
    return { checked: false };
  }
}
