import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  StudioRecurringBreakRule,
  StudioTimedBlock,
} from "@/lib/types/database";

type PgErr = { code?: string | null } | null | undefined;

const UNDEFINED_COLUMN_CODES = new Set(["42703", "PGRST204"]);

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUndefinedColumn(error: PgErr): boolean {
  return !!error && UNDEFINED_COLUMN_CODES.has(error.code ?? "");
}

function failClosed(error: PgErr, what: string): never {
  throw new Error(`scoped_unavailability_read_failed:${what}:${error?.code ?? "unknown"}`);
}

function warnColumnAbsent(what: string): void {
  console.warn(`scoped_unavailability_column_absent:${what}`);
}

export type ScopeLoad =
  | { mode: "legacy" }
  | { mode: "studio-default" }
  | { mode: "practitioner"; practitionerId: string };

function scopedOrFilter(practitionerId: string): string {
  if (!UUID_RE.test(practitionerId)) {
    failClosed({ code: "invalid_practitioner_id" }, "scope_filter");
  }
  return `practitioner_id.is.null,practitioner_id.eq.${practitionerId}`;
}

export async function getScopedUpcomingTimedBlocksSafe(
  supabase: SupabaseClient,
  studioId: string,
  nowIso: string,
  scope: ScopeLoad,
): Promise<StudioTimedBlock[]> {
  let query = supabase
    .from("studio_timed_blocks")
    .select("*")
    .eq("studio_id", studioId)
    .gt("ends_at", nowIso);
  if (scope.mode === "legacy") {
    query = query.is("practitioner_id", null);
  } else if (scope.mode === "practitioner") {
    query = query.or(scopedOrFilter(scope.practitionerId));
  }
  const res = await query.order("starts_at");
  if (!res.error) return (res.data ?? []) as StudioTimedBlock[];
  if (!isUndefinedColumn(res.error)) failClosed(res.error, "timed_blocks");
  warnColumnAbsent("timed_blocks");
  const legacy = await supabase
    .from("studio_timed_blocks")
    .select("*")
    .eq("studio_id", studioId)
    .gt("ends_at", nowIso)
    .order("starts_at");
  if (legacy.error) failClosed(legacy.error, "timed_blocks");
  return (legacy.data ?? []) as StudioTimedBlock[];
}

export async function getScopedRecurringBreakRulesSafe(
  supabase: SupabaseClient,
  studioId: string,
  scope: ScopeLoad,
): Promise<StudioRecurringBreakRule[]> {
  let query = supabase
    .from("studio_recurring_break_rules")
    .select("*")
    .eq("studio_id", studioId);
  if (scope.mode === "legacy") {
    query = query.is("practitioner_id", null);
  } else if (scope.mode === "practitioner") {
    query = query.or(scopedOrFilter(scope.practitionerId));
  }
  const res = await query.order("created_at");
  if (!res.error) return (res.data ?? []) as StudioRecurringBreakRule[];
  if (!isUndefinedColumn(res.error)) failClosed(res.error, "recurring_rules");
  warnColumnAbsent("recurring_rules");
  const legacy = await supabase
    .from("studio_recurring_break_rules")
    .select("*")
    .eq("studio_id", studioId)
    .order("created_at");
  if (legacy.error) failClosed(legacy.error, "recurring_rules");
  return (legacy.data ?? []) as StudioRecurringBreakRule[];
}

export type DirectoryPractitioner = {
  id: string;
  display_name: string;
  color: string;
  role: string;
  active: boolean;
};

export type PractitionerDirectory = {
  selectablePractitioners: DirectoryPractitioner[];
  practitionerDirectory: DirectoryPractitioner[];
  byId: Map<string, DirectoryPractitioner>;
};

export async function getPractitionerDirectory(
  supabase: SupabaseClient,
  studioId: string,
): Promise<PractitionerDirectory> {
  const { data, error } = await supabase
    .from("practitioners")
    .select("id, display_name, color, role, active")
    .eq("studio_id", studioId)
    .order("role", { ascending: true })
    .order("display_name", { ascending: true });
  if (error) failClosed(error, "practitioner_directory");
  const all = (data ?? []) as DirectoryPractitioner[];
  return {
    practitionerDirectory: all,
    selectablePractitioners: all.filter((p) => p.active),
    byId: new Map(all.map((p) => [p.id, p])),
  };
}

export function scopeLabel(
  practitionerId: string | null,
  directory: Pick<PractitionerDirectory, "byId">,
): string {
  if (!practitionerId) return "All practitioners";
  const p = directory.byId.get(practitionerId);
  if (!p) return "A former practitioner";
  return p.active ? `Only ${p.display_name}` : `Only ${p.display_name}, inactive`;
}
