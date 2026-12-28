import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  StudioAvailabilityDefault,
  StudioAvailabilityOverride,
} from "@/lib/types/database";
import {
  getStudioWideDefaultsSafe,
  getStudioWideOverridesSafe,
} from "@/lib/booking/studio-wide-availability";
import { dbErrorCode } from "@/lib/logging/error-class";

export type ScheduleScope =
  | { kind: "studio"; practitionerId: null }
  | { kind: "practitioner"; practitionerId: string };

export type ScopePractitioner = {
  id: string;
  display_name: string;
  color: string;
  role: string;
};

export type EffectiveDay = {
  day_of_week: number;
  is_open: boolean;
  open_time: string | null;
  close_time: string | null;
  source: "studio_default" | "practitioner";
  hasCustom: boolean;
};

export type EffectiveOverride = {
  effective_date: string;
  is_open: boolean;
  open_time: string | null;
  close_time: string | null;
  note: string | null;
  source: "studio_override" | "practitioner_override";
  hasCustom: boolean;
};

const hhmm = (t: string | null): string | null => (t ? t.slice(0, 5) : null);

export async function getActivePractitioners(
  supabase: SupabaseClient,
  studioId: string,
): Promise<ScopePractitioner[]> {
  const { data, error } = await supabase
    .from("practitioners")
    .select("id, display_name, color, role")
    .eq("studio_id", studioId)
    .eq("active", true)
    .order("role", { ascending: true })
    .order("display_name", { ascending: true });
  if (error) throw new Error(`Failed to load practitioners: ${dbErrorCode(error)}`);
  return (data ?? []) as ScopePractitioner[];
}

export function resolveScope(
  requested: string | null | undefined,
  activePractitioners: ScopePractitioner[],
): ScheduleScope {
  if (!requested) return { kind: "studio", practitionerId: null };
  const match = activePractitioners.find((p) => p.id === requested);
  return match
    ? { kind: "practitioner", practitionerId: match.id }
    : { kind: "studio", practitionerId: null };
}

export async function studioWideDefaults(
  supabase: SupabaseClient,
  studioId: string,
): Promise<StudioAvailabilityDefault[]> {
  return getStudioWideDefaultsSafe(supabase, studioId);
}

async function practitionerDefaults(
  supabase: SupabaseClient,
  studioId: string,
  practitionerId: string,
): Promise<StudioAvailabilityDefault[]> {
  const { data, error } = await supabase
    .from("studio_availability_default")
    .select("*")
    .eq("studio_id", studioId)
    .eq("practitioner_id", practitionerId)
    .order("day_of_week");
  if (error)
    throw new Error(`Failed to load practitioner hours: ${dbErrorCode(error)}`);
  return (data ?? []) as StudioAvailabilityDefault[];
}

export async function studioWideOverrides(
  supabase: SupabaseClient,
  studioId: string,
  startDate: string,
  endDate: string,
): Promise<StudioAvailabilityOverride[]> {
  return getStudioWideOverridesSafe(supabase, studioId, startDate, endDate);
}

async function practitionerOverrides(
  supabase: SupabaseClient,
  studioId: string,
  practitionerId: string,
  startDate: string,
  endDate: string,
): Promise<StudioAvailabilityOverride[]> {
  const { data, error } = await supabase
    .from("studio_availability_overrides")
    .select("*")
    .eq("studio_id", studioId)
    .eq("practitioner_id", practitionerId)
    .gte("effective_date", startDate)
    .lte("effective_date", endDate)
    .order("effective_date");
  if (error)
    throw new Error(`Failed to load practitioner overrides: ${dbErrorCode(error)}`);
  return (data ?? []) as StudioAvailabilityOverride[];
}

export function computeEffectiveWeek(
  studioDefaults: StudioAvailabilityDefault[],
  practitionerDefaults: StudioAvailabilityDefault[] | null,
): EffectiveDay[] {
  const studioByDow = new Map(studioDefaults.map((r) => [r.day_of_week, r]));
  const pracByDow = new Map(
    (practitionerDefaults ?? []).map((r) => [r.day_of_week, r]),
  );
  const week: EffectiveDay[] = [];
  for (let dow = 0; dow < 7; dow++) {
    const custom = pracByDow.get(dow);
    if (practitionerDefaults && custom) {
      week.push({
        day_of_week: dow,
        is_open: custom.is_open,
        open_time: hhmm(custom.open_time),
        close_time: hhmm(custom.close_time),
        source: "practitioner",
        hasCustom: true,
      });
    } else {
      const s = studioByDow.get(dow);
      week.push({
        day_of_week: dow,
        is_open: s?.is_open ?? false,
        open_time: hhmm(s?.open_time ?? null),
        close_time: hhmm(s?.close_time ?? null),
        source: "studio_default",
        hasCustom: false,
      });
    }
  }
  return week;
}

export function computeEffectiveOverrides(
  studioOverrides: StudioAvailabilityOverride[],
  practitionerOverrides: StudioAvailabilityOverride[] | null,
): EffectiveOverride[] {
  const byDate = new Map<string, EffectiveOverride>();
  for (const s of studioOverrides) {
    byDate.set(s.effective_date, {
      effective_date: s.effective_date,
      is_open: s.is_open,
      open_time: hhmm(s.open_time),
      close_time: hhmm(s.close_time),
      note: s.note ?? null,
      source: "studio_override",
      hasCustom: false,
    });
  }
  for (const p of practitionerOverrides ?? []) {
    byDate.set(p.effective_date, {
      effective_date: p.effective_date,
      is_open: p.is_open,
      open_time: hhmm(p.open_time),
      close_time: hhmm(p.close_time),
      note: p.note ?? null,
      source: "practitioner_override",
      hasCustom: true,
    });
  }
  return [...byDate.values()].sort((a, b) =>
    a.effective_date < b.effective_date ? -1 : 1,
  );
}

export function startAvailabilityRange(
  supabase: SupabaseClient,
  studioId: string,
  startDate: string,
  endDate: string,
) {
  const studio = Promise.all([
    studioWideDefaults(supabase, studioId),
    studioWideOverrides(supabase, studioId, startDate, endDate),
  ]).then(([week, overrides]) => ({ week, overrides }));

  async function forPractitioner(practitionerId: string) {
    const [base, defaults, overrides] = await Promise.all([
      studio,
      practitionerDefaults(supabase, studioId, practitionerId),
      practitionerOverrides(supabase, studioId, practitionerId, startDate, endDate),
    ]);
    return {
      week: computeEffectiveWeek(base.week, defaults),
      overrides: computeEffectiveOverrides(base.overrides, overrides),
    };
  }

  return { studio, forPractitioner };
}

export async function loadScopedAvailability(
  supabase: SupabaseClient,
  studioId: string,
  scope: ScheduleScope,
  startDate: string,
  endDate: string,
): Promise<{ week: EffectiveDay[]; overrides: EffectiveOverride[] }> {
  const range = startAvailabilityRange(supabase, studioId, startDate, endDate);
  if (scope.kind === "practitioner") return range.forPractitioner(scope.practitionerId);
  const { week, overrides } = await range.studio;
  return {
    week: computeEffectiveWeek(week, null),
    overrides: computeEffectiveOverrides(overrides, null),
  };
}
