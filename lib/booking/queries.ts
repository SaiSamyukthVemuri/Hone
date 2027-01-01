import { STAFF_BOOKABLE } from "@/lib/booking/staff-services";
import { createClient } from "@/lib/supabase/server";
import { serviceSelect, type ProfileReadOptions } from "@/lib/clients/profile-pricing";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { isMissingColumnError } from "@/lib/db/missing-column";
import { clientDisplayName } from "@/lib/clients/identity";
import { preferredNameColumn } from "@/lib/clients/preferred-name-read";
import type {
  Appointment,
  Service,
  Studio,
  StudioAvailabilityDefault,
  StudioAvailabilityOverride,
  StudioBlockout,
  StudioRecurringBreakOccurrence,
  StudioTimedBlock,
} from "@/lib/types/database";
import { dbErrorCode, dbFailureCode } from "@/lib/logging/error-class";

const activeServiceFields = {
  calendar: ["id", "name", "modality", "sort_order", "default_duration_minutes", "price_cents", "staff_booking"],
  readiness: ["active", "name", "modality", "default_duration_minutes"],
} as const satisfies Record<string, readonly (keyof Service)[]>;

type ServiceProjection = keyof typeof activeServiceFields;
type ProjectedService<K extends ServiceProjection> = K extends ServiceProjection
  ? Pick<Service, (typeof activeServiceFields)[K][number]>
  : never;
export type ReadinessService = ProjectedService<"readiness">;
type ServiceRead = ProfileReadOptions | ServiceProjection;

function activeServiceSelect(read: ServiceRead) {
  return typeof read === "string" ? activeServiceFields[read].join(", ") : serviceSelect(read);
}

export function getActiveServices<K extends ServiceProjection>(
  studioId: string,
  projection: K,
): Promise<ProjectedService<K>[]>;
export function getActiveServices(studioId: string, options?: ProfileReadOptions): Promise<Service[]>;
export async function getActiveServices(studioId: string, read: ServiceRead = {}) {
  const supabase = await createClient();
  const menu = supabase
    .from("services")
    .select<string, Service | ProjectedService<ServiceProjection>>(activeServiceSelect(read))
    .eq("studio_id", studioId);
  const { data, error } = await (read === "calendar" ? menu.or(STAFF_BOOKABLE) : menu.eq("active", true))
    .order("sort_order", { ascending: true })
    .order("name");
  if (error) throw new Error(`Failed to load services: ${dbErrorCode(error)}`);
  const rows = data ?? [];
  return typeof read !== "string" && read.includePrices === false
    ? rows.map((r) => ({ ...r, price_cents: null }))
    : rows;
}

export async function servicesHaveCalendarColor(studioId: string): Promise<boolean> {
  const supabase = await createClient();
  const { error } = await supabase
    .from("services")
    .select("calendar_color")
    .eq("studio_id", studioId)
    .limit(1);
  if (error) {
    if (isMissingColumnError(error, "calendar_color")) return false;
    throw new Error(`Failed to probe calendar color: ${dbErrorCode(error)}`);
  }
  return true;
}

export async function getAllServices(studioId: string): Promise<Service[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("services")
    .select("*")
    .eq("studio_id", studioId)
    .order("active", { ascending: false })
    .order("sort_order", { ascending: true })
    .order("name")
    .order("id");
  if (error) throw new Error(`Failed to load services: ${dbErrorCode(error)}`);
  return (data ?? []) as Service[];
}

export async function getAvailabilityDefaults(
  studioId: string,
  requireComplete = false,
): Promise<StudioAvailabilityDefault[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("studio_availability_default")
    .select("*")
    .eq("studio_id", studioId)
    .order("day_of_week");
  if (error)
    throw new Error(`Failed to load weekly defaults: ${dbErrorCode(error)}`);
  if (requireComplete && (!Array.isArray(data) || data.length >= 1000)) throw new Error("Incomplete open time");
  return (data ?? []) as StudioAvailabilityDefault[];
}

export async function getOverridesForRange(
  studioId: string,
  startDate: string,
  endDate: string,
  requireComplete = false,
): Promise<StudioAvailabilityOverride[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("studio_availability_overrides")
    .select("*")
    .eq("studio_id", studioId)
    .gte("effective_date", startDate)
    .lte("effective_date", endDate)
    .order("effective_date");
  if (error) throw new Error(`Failed to load overrides: ${dbErrorCode(error)}`);
  if (requireComplete && (!Array.isArray(data) || data.length >= 1000)) throw new Error("Incomplete open time");
  return (data ?? []) as StudioAvailabilityOverride[];
}

export async function getBlockouts(studioId: string, requireComplete = false): Promise<StudioBlockout[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("studio_blockouts")
    .select("*")
    .eq("studio_id", studioId)
    .order("starts_on");
  if (error) throw new Error(`Failed to load blockouts: ${dbErrorCode(error)}`);
  if (requireComplete && (!Array.isArray(data) || data.length >= 1000)) throw new Error("Incomplete open time");
  return (data ?? []) as StudioBlockout[];
}

export async function getTimedBlocksForRange(
  studioId: string,
  startIso: string,
  endIso: string,
): Promise<StudioTimedBlock[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("studio_timed_blocks")
    .select("*")
    .eq("studio_id", studioId)
    .lt("starts_at", endIso)
    .gt("ends_at", startIso)
    .order("starts_at");
  if (error)
    throw new Error(`Failed to load timed blocks: ${dbErrorCode(error)}`);
  return (data ?? []) as StudioTimedBlock[];
}

export async function getUpcomingTimedBlocks(
  studioId: string,
  nowIso: string,
): Promise<StudioTimedBlock[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("studio_timed_blocks")
    .select("*")
    .eq("studio_id", studioId)
    .gt("ends_at", nowIso)
    .order("starts_at");
  if (error)
    throw new Error(`Failed to load timed blocks: ${dbErrorCode(error)}`);
  return (data ?? []) as StudioTimedBlock[];
}

export type RecurringBreakOccurrenceWithRule =
  StudioRecurringBreakOccurrence & {
    rule: { label: string; id?: string; updated_at?: string | null } | null;
  };

export async function getRecurringBreakOccurrencesForRange(
  studioId: string,
  startIso: string,
  endIso: string,
): Promise<RecurringBreakOccurrenceWithRule[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("studio_recurring_break_occurrences")
    .select("*, rule:studio_recurring_break_rules(id, label, updated_at)")
    .eq("studio_id", studioId)
    .lt("starts_at", endIso)
    .gt("ends_at", startIso)
    .order("starts_at");
  if (error)
    throw new Error(`Failed to load recurring break occurrences: ${dbErrorCode(error)}`);
  type RuleRef = { id?: string; label: string; updated_at?: string | null };
  type Raw = StudioRecurringBreakOccurrence & {
    rule: RuleRef | RuleRef[] | null;
  };
  return ((data ?? []) as Raw[]).map((row) => ({
    ...row,
    rule: Array.isArray(row.rule) ? (row.rule[0] ?? null) : row.rule,
  }));
}

const RANGE_APPOINTMENT_COLUMNS = [
  "id", "starts_at", "ends_at", "duration_minutes", "status", "practitioner_id", "updated_at",
] as const;
type RangeAppointment = Pick<Appointment, (typeof RANGE_APPOINTMENT_COLUMNS)[number]>;

export type AppointmentWithPractitionerColor = RangeAppointment & {
  practitioner: { id: string; color: string; display_name?: string | null } | null;
  client: { id: string; name: string } | null;
  service: {
    id: string;
    name: string;
    modality: string | null;
    calendar_color: string | null;
  } | null;
};

type AppointmentRangeOptions = { endsAfterIso?: string };

export async function getAppointmentsForRange(
  studioId: string,
  startIso: string,
  endIso: string,
  options?: AppointmentRangeOptions,
): Promise<AppointmentWithPractitionerColor[]> {
  const supabase = await createClient();
  const baseFor = (withPreferred: boolean) =>
    `${RANGE_APPOINTMENT_COLUMNS.join(", ")}, practitioner:practitioners!appointments_practitioner_same_studio_fk(id, color, display_name), client:clients(id, ${preferredNameColumn(withPreferred)}name), `;
  let includePreferred = true;
  const runSelect = (serviceEmbed: string, afterId: string | null) => {
    let query = supabase
      .from("appointments")
      .select(`${baseFor(includePreferred)}${serviceEmbed}`, afterId === null ? { count: "exact" } : undefined)
      .eq("studio_id", studioId)
      .gte("starts_at", startIso)
      .lt("starts_at", endIso);
    if (options?.endsAfterIso !== undefined) query = query.gt("ends_at", options.endsAfterIso);
    if (afterId !== null) query = query.gt("id", afterId);
    return query.order("id").range(0, 999);
  };

  const appointments: unknown[] = [];
  const seen = new Set<string>();
  let afterId: string | null = null;
  let serviceEmbed = "service:services(id, name, modality, calendar_color)";
  let expected: number | null = null;
  for (;;) {
    let { data, error, count } = await runSelect(serviceEmbed, afterId);
    if (error && includePreferred && isMissingColumnError(error, "preferred_name")) {
      includePreferred = false;
      ({ data, error, count } = await runSelect(serviceEmbed, afterId));
    }
    if (error && isMissingColumnError(error, "calendar_color")) {
      serviceEmbed = "service:services(id, name, modality)";
      ({ data, error, count } = await runSelect(serviceEmbed, afterId));
    }
    if (error) throw new Error("Failed to load appointments");
    if (afterId === null && typeof count === "number") expected = count;
    const rows = (data ?? []) as unknown as Array<{ id: string }>;
    if (rows.length === 0) break;
    for (const row of rows) {
      if (seen.has(row.id)) throw new Error("Failed to load appointments");
      seen.add(row.id);
      appointments.push(row);
    }
    const firstPage = afterId === null;
    afterId = rows[rows.length - 1].id;
    // Constraint: stop early only when page one holds its own exact count; else page to empty.
    if (firstPage && expected !== null && rows.length >= expected) break;
  }

  type Raw = RangeAppointment & {
    practitioner:
      | { id: string; color: string; display_name?: string | null }
      | { id: string; color: string; display_name?: string | null }[]
      | null;
    client:
      | { id: string; name: string; preferred_name?: string | null }
      | { id: string; name: string; preferred_name?: string | null }[]
      | null;
    service:
      | { id: string; name: string; modality: string | null; calendar_color?: string | null }
      | { id: string; name: string; modality: string | null; calendar_color?: string | null }[]
      | null;
  };
  return (appointments as Raw[]).sort((a, b) =>
    Date.parse(a.starts_at) - Date.parse(b.starts_at)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  ).map((row) => {
    const p = Array.isArray(row.practitioner)
      ? row.practitioner[0] ?? null
      : row.practitioner;
    const rawC = Array.isArray(row.client)
      ? row.client[0] ?? null
      : row.client;
    const c = rawC ? { id: rawC.id, name: clientDisplayName(rawC) } : null;
    const rawS = Array.isArray(row.service)
      ? row.service[0] ?? null
      : row.service;
    const s = rawS
      ? { ...rawS, calendar_color: rawS.calendar_color ?? null }
      : null;
    return { ...row, practitioner: p, client: c, service: s };
  });
}

export async function getStudioBySlug(slug: string): Promise<Studio | null> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("studios")
    .select("*")
    .eq("slug", slug)
    .maybeSingle();
  if (error) throw new Error(`Failed to load studio: ${dbFailureCode(error)}`);
  return (data ?? null) as Studio | null;
}
