import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  StudioAvailabilityDefault,
  StudioAvailabilityOverride,
} from "@/lib/types/database";

type PgErr = { code?: string | null } | null | undefined;

const UNDEFINED_COLUMN_CODES = new Set(["42703", "PGRST204"]);

function isUndefinedColumn(error: PgErr): boolean {
  return !!error && UNDEFINED_COLUMN_CODES.has(error.code ?? "");
}

function failClosed(error: PgErr, what: string): never {
  throw new Error(`availability_read_failed:${what}:${error?.code ?? "unknown"}`);
}

function warnColumnAbsent(what: string): void {
  // eslint-disable-next-line no-console
  console.warn(`availability_studio_wide_column_absent:${what}`);
}

export async function getStudioWideDefaultsSafe(
  supabase: SupabaseClient,
  studioId: string,
): Promise<StudioAvailabilityDefault[]> {
  const scoped = await supabase
    .from("studio_availability_default")
    .select("*")
    .eq("studio_id", studioId)
    .is("practitioner_id", null)
    .order("day_of_week");
  if (!scoped.error) return (scoped.data ?? []) as StudioAvailabilityDefault[];
  if (!isUndefinedColumn(scoped.error)) failClosed(scoped.error, "defaults");
  warnColumnAbsent("defaults");
  const legacy = await supabase
    .from("studio_availability_default")
    .select("*")
    .eq("studio_id", studioId)
    .order("day_of_week");
  if (legacy.error) failClosed(legacy.error, "defaults");
  return (legacy.data ?? []) as StudioAvailabilityDefault[];
}

export async function getStudioWideOverridesSafe(
  supabase: SupabaseClient,
  studioId: string,
  startDate: string,
  endDate: string,
): Promise<StudioAvailabilityOverride[]> {
  const scoped = await supabase
    .from("studio_availability_overrides")
    .select("*")
    .eq("studio_id", studioId)
    .is("practitioner_id", null)
    .gte("effective_date", startDate)
    .lte("effective_date", endDate)
    .order("effective_date");
  if (!scoped.error) return (scoped.data ?? []) as StudioAvailabilityOverride[];
  if (!isUndefinedColumn(scoped.error)) failClosed(scoped.error, "overrides");
  warnColumnAbsent("overrides");
  const legacy = await supabase
    .from("studio_availability_overrides")
    .select("*")
    .eq("studio_id", studioId)
    .gte("effective_date", startDate)
    .lte("effective_date", endDate)
    .order("effective_date");
  if (legacy.error) failClosed(legacy.error, "overrides");
  return (legacy.data ?? []) as StudioAvailabilityOverride[];
}

type WindowRow = {
  is_open: boolean;
  open_time: string | null;
  close_time: string | null;
};

export async function getStudioWideDaySafe(
  supabase: SupabaseClient,
  studioId: string,
  dayOfWeek: number,
): Promise<WindowRow | null> {
  const scoped = await supabase
    .from("studio_availability_default")
    .select("is_open, open_time, close_time")
    .eq("studio_id", studioId)
    .eq("day_of_week", dayOfWeek)
    .is("practitioner_id", null)
    .maybeSingle();
  if (!scoped.error) return (scoped.data as WindowRow | null) ?? null;
  if (!isUndefinedColumn(scoped.error)) failClosed(scoped.error, "day");
  warnColumnAbsent("day");
  const legacy = await supabase
    .from("studio_availability_default")
    .select("is_open, open_time, close_time")
    .eq("studio_id", studioId)
    .eq("day_of_week", dayOfWeek)
    .maybeSingle();
  if (legacy.error) failClosed(legacy.error, "day");
  return (legacy.data as WindowRow | null) ?? null;
}

export async function getStudioWideOverrideDaySafe(
  supabase: SupabaseClient,
  studioId: string,
  effectiveDate: string,
): Promise<WindowRow | null> {
  const scoped = await supabase
    .from("studio_availability_overrides")
    .select("is_open, open_time, close_time")
    .eq("studio_id", studioId)
    .eq("effective_date", effectiveDate)
    .is("practitioner_id", null)
    .maybeSingle();
  if (!scoped.error) return (scoped.data as WindowRow | null) ?? null;
  if (!isUndefinedColumn(scoped.error)) failClosed(scoped.error, "override_day");
  warnColumnAbsent("override_day");
  const legacy = await supabase
    .from("studio_availability_overrides")
    .select("is_open, open_time, close_time")
    .eq("studio_id", studioId)
    .eq("effective_date", effectiveDate)
    .maybeSingle();
  if (legacy.error) failClosed(legacy.error, "override_day");
  return (legacy.data as WindowRow | null) ?? null;
}
