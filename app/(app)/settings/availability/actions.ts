"use server";

import { STALE_BLOCK_MESSAGE, readExpectedBlockVersion } from "@/lib/booking/timed-block-version";
import type { SupabaseClient } from "@supabase/supabase-js";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import {
  localDateString,
  localLongDate,
  todayInTz,
  utcInstantFromLocal,
  formatTimeForStudio,
  resolveTimeFormat,
  type TimeFormat,
} from "@/lib/booking/tz";
import { maxPublicBookingHorizonDays } from "@/lib/booking/horizon";
import type { Practitioner, Studio } from "@/lib/types/database";
import { dbErrorCode, failureCode } from "@/lib/logging/error-class";
import { ACTION_OK, actionFailed, type ActionResult } from "@/lib/actions/action-result";
import {
  SELF_ONLY_AVAILABILITY_MESSAGE,
  scheduleEditorAllowed,
} from "@/lib/booking/schedule-editor";
import { findPractitionerAvailabilityConflicts } from "@/lib/booking/availability-conflicts";
import { practitionerHoursOn } from "@/lib/booking/practitioner-hours";

export type BlockActionResult =
  | { ok: true }
  | { ok: false; error: string; stale?: true };

const FALLBACK_CONFLICT_MESSAGE =
  "This time overlaps an existing appointment or blocked period. Choose another time or resolve the existing calendar item first.";

function formatTimeInTz(iso: string, tz: string, format: TimeFormat): string {
  return formatTimeForStudio(new Date(iso), tz, format);
}

function formatDateInTz(iso: string, tz: string): string {
  const long = localLongDate(new Date(iso), tz);
  return long.replace(/,\s*\d{4}$/, "");
}

type ConflictRow = {
  source_kind: string;
  starts_at: string;
  ends_at: string;
  resource_key: string;
};

function conflictMessageFromRow(
  row: ConflictRow | undefined,
  tz: string,
  format: TimeFormat,
  fallback: string,
): string {
  if (!row) return fallback;
  const dateFmt = formatDateInTz(row.starts_at, tz);
  const startFmt = formatTimeInTz(row.starts_at, tz, format);
  const endFmt = formatTimeInTz(row.ends_at, tz, format);
  switch (row.source_kind) {
    case "appointment":
      return `This overlaps an appointment on ${dateFmt} from ${startFmt} to ${endFmt}. Choose a time that does not overlap that appointment, or reschedule or cancel it first.`;
    case "timed_block":
      return `This overlaps an existing blocked period on ${dateFmt} from ${startFmt} to ${endFmt}. Edit or remove the existing block first.`;
    case "recurring_break_occurrence":
      return `This overlaps a repeating break on ${dateFmt} from ${startFmt} to ${endFmt}. Edit or remove that break first.`;
    case "full_day_blockout":
      return `This overlaps an existing full-day blockout on ${dateFmt}. Edit or remove the existing blockout first.`;
    default:
      return fallback;
  }
}

async function describeTimedConflict(
  admin: SupabaseClient,
  args: {
    studioId: string;
    tz: string;
    format: TimeFormat;
    practitionerId: string | null;
    startsAt: string;
    endsAt: string;
    exclude?: { kind: string; id: string };
  },
): Promise<string> {
  const { data } = await admin.rpc("find_scoped_calendar_conflict", {
    p_studio_id: args.studioId,
    p_practitioner_id: args.practitionerId,
    p_starts_at: args.startsAt,
    p_ends_at: args.endsAt,
    p_exclude_kind: args.exclude?.kind ?? null,
    p_exclude_id: args.exclude?.id ?? null,
  });
  const row = (data as ConflictRow[] | null)?.[0];
  return conflictMessageFromRow(row, args.tz, args.format, FALLBACK_CONFLICT_MESSAGE);
}

async function describeRecurringConflict(
  admin: SupabaseClient,
  args: {
    studioId: string;
    tz: string;
    format: TimeFormat;
    practitionerId: string | null;
    days: number[];
    startLocal: string;
    endLocal: string;
    horizonEnd: string;
    excludeRuleId?: string | null;
  },
): Promise<string> {
  const { data } = await admin.rpc("find_recurring_break_conflict", {
    p_studio_id: args.studioId,
    p_practitioner_id: args.practitionerId,
    p_days_of_week: args.days,
    p_start_local: args.startLocal,
    p_end_local: args.endLocal,
    p_horizon_end: args.horizonEnd,
    p_exclude_rule_id: args.excludeRuleId ?? null,
  });
  const row = (data as ConflictRow[] | null)?.[0];
  return conflictMessageFromRow(row, args.tz, args.format, RECURRING_BREAK_CONFLICT_MESSAGE);
}

function logAvailabilityDbError(
  action: string,
  stage: string,
  code: string | undefined,
): void {
  console.error(`availability_action_db_error:${action}:${stage}:${code ?? "unknown"}`);
}

function trimmed(value: FormDataEntryValue | null): string {
  return typeof value === "string" ? value.trim() : "";
}

function nullable(value: FormDataEntryValue | null): string | null {
  const t = trimmed(value);
  return t.length === 0 ? null : t;
}

function resolveSubmittedScope(
  formData: FormData,
  existing: string | null | undefined,
): string | null {
  if (!formData.has("practitioner_id")) return existing ?? null;
  const raw = trimmed(formData.get("practitioner_id"));
  return raw === "" ? null : raw;
}

function scopeGuardMessage(code: string | undefined): string | null {
  switch (code) {
    case "42501":
      return "Per-practitioner scheduling is not enabled for this studio, so this item must apply to all practitioners.";
    case "23514":
      return "That practitioner is no longer active. Choose an active practitioner, or make this item apply to all practitioners.";
    case "23503":
      return "That practitioner does not belong to this studio.";
    default:
      return null;
  }
}

async function assertOwnerWithStudio(): Promise<{
  studio: Studio;
  practitioner: Practitioner;
}> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    throw new Error("Only studio owners can change availability.");
  }
  return { studio, practitioner };
}

async function ownerOrFailure(): Promise<
  { ok: true; studioId: string; practitionerId: string } | { ok: false; error: string }
> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return { ok: false, error: "Only the studio owner can change availability." };
  }
  return { ok: true, studioId: studio.id, practitionerId: practitioner.id };
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export async function upsertDayDefaultAction(formData: FormData): Promise<ActionResult> {
  const owner = await ownerOrFailure();
  if (!owner.ok) return owner;
  const { studioId, practitionerId } = owner;
  const dowRaw = trimmed(formData.get("day_of_week"));
  const dow = Number(dowRaw);
  if (!Number.isFinite(dow) || dow < 0 || dow > 6) {
    return actionFailed("Choose a day of the week, then save again.");
  }
  const isOpen = trimmed(formData.get("is_open")) === "true";
  const open = nullable(formData.get("open_time"));
  const close = nullable(formData.get("close_time"));

  if (isOpen) {
    if (!open || !close)
      return actionFailed("Enter both an opening and a closing time, or mark the day closed.");
    if (!TIME_RE.test(open) || !TIME_RE.test(close))
      return actionFailed("Enter the times as hours and minutes, for example 09:00.");
    if (open >= close)
      return actionFailed("The closing time must be after the opening time.");
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("upsert_availability_day_locked", {
    p_studio_id: studioId,
    p_actor_practitioner_id: practitionerId,
    p_scope_practitioner_id: null,
    p_day_of_week: dow,
    p_is_open: isOpen,
    p_open_time: isOpen ? open : null,
    p_close_time: isOpen ? close : null,
  });
  if (error || data !== "ok") {
    logAvailabilityDbError("upsert_day_default", "rpc", failureCode(error, data));
    return actionFailed("Could not save these hours. Try again, and contact support if it keeps happening.");
  }
  revalidatePath("/settings/availability");
  return ACTION_OK;
}

export async function saveWeeklyDefaultsAction(formData: FormData): Promise<ActionResult> {
  const owner = await ownerOrFailure();
  if (!owner.ok) return owner;
  const { studioId } = owner;

  const days: {
    day_of_week: number;
    is_open: boolean;
    open_time: string | null;
    close_time: string | null;
  }[] = [];

  for (let dow = 0; dow < 7; dow++) {
    const isOpen = trimmed(formData.get(`is_open_${dow}`)) === "true";
    const open = nullable(formData.get(`open_time_${dow}`));
    const close = nullable(formData.get(`close_time_${dow}`));
    if (isOpen) {
      if (!open || !close)
        return actionFailed("Enter both an opening and a closing time for every open day, or mark the day closed.");
      if (open >= close)
        return actionFailed("The closing time must be after the opening time on every open day.");
    }
    days.push({
      day_of_week: dow,
      is_open: isOpen,
      open_time: isOpen ? open : null,
      close_time: isOpen ? close : null,
    });
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("save_weekly_availability", {
    p_studio_id: studioId,
    p_scope_practitioner_id: null,
    p_days: days,
  });
  if (error) {
    logAvailabilityDbError("save_weekly_defaults", "rpc", dbErrorCode(error));
    return actionFailed("Could not save these hours. Try again, and contact support if it keeps happening.");
  }
  if (data !== "ok") {
    logAvailabilityDbError("save_weekly_defaults", "result", typeof data === "string" ? data : "unknown");
    return actionFailed("Could not save these hours. Try again, and contact support if it keeps happening.");
  }
  revalidatePath("/settings/availability");
  return ACTION_OK;
}

export async function upsertOverrideAction(formData: FormData): Promise<ActionResult> {
  const owner = await ownerOrFailure();
  if (!owner.ok) return owner;
  const { studioId, practitionerId } = owner;
  const effectiveDate = trimmed(formData.get("effective_date"));
  if (!effectiveDate) return actionFailed("Choose the date, then save again.");
  const isOpen = trimmed(formData.get("is_open")) === "true";
  const open = nullable(formData.get("open_time"));
  const close = nullable(formData.get("close_time"));
  const note = nullable(formData.get("note"));

  if (isOpen) {
    if (!open || !close)
      return actionFailed("Enter both an opening and a closing time, or mark the date closed.");
    if (open >= close)
      return actionFailed("The closing time must be after the opening time.");
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("upsert_availability_override_locked", {
    p_studio_id: studioId,
    p_actor_practitioner_id: practitionerId,
    p_scope_practitioner_id: null,
    p_effective_date: effectiveDate,
    p_is_open: isOpen,
    p_open_time: isOpen ? open : null,
    p_close_time: isOpen ? close : null,
    p_note: note,
  });
  if (error || data !== "ok") {
    logAvailabilityDbError("upsert_override", "rpc", failureCode(error, data));
    return actionFailed("Could not save this date. Try again, and contact support if it keeps happening.");
  }
  revalidatePath("/settings/availability");
  return ACTION_OK;
}

export async function deleteOverrideAction(formData: FormData): Promise<ActionResult> {
  const owner = await ownerOrFailure();
  if (!owner.ok) return owner;
  const { studioId, practitionerId } = owner;
  const id = trimmed(formData.get("id"));
  if (!id) return actionFailed("That date could not be found. Reload the page and try again.");
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("delete_availability_override_locked", {
    p_studio_id: studioId,
    p_actor_practitioner_id: practitionerId,
    p_id: id,
    p_scope_practitioner_id: null,
    p_effective_date: null,
  });
  if (error || data !== "ok") {
    logAvailabilityDbError("delete_override", "rpc", failureCode(error, data));
    return actionFailed("Could not remove this date. Try again, and contact support if it keeps happening.");
  }
  revalidatePath("/settings/availability");
  return ACTION_OK;
}

export type AvailabilityConflictView = { date: string; start: string; end: string };

export type AvailabilityActionResult =
  | { ok: true; conflicts?: AvailabilityConflictView[]; conflictsUnchecked?: true }
  | { ok: false; error: string };

async function scheduleEditorFor(
  scopePractitionerId: string | null,
): Promise<
  | { ok: true; studio: Studio; practitioner: Practitioner }
  | { ok: false; error: string }
> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!scheduleEditorAllowed(practitioner, scopePractitionerId)) {
    return { ok: false, error: SELF_ONLY_AVAILABILITY_MESSAGE };
  }
  return { ok: true, studio, practitioner };
}

function revalidateAvailabilityViews(): void {
  revalidatePath("/settings/availability");
  revalidatePath("/settings/my-availability");
  revalidatePath("/calendar");
}

async function savedWithConflicts(
  admin: SupabaseClient,
  studio: Studio,
  practitionerId: string | null,
): Promise<AvailabilityActionResult> {
  if (!practitionerId) return { ok: true, conflicts: [] };
  try {
    const rows = await findPractitionerAvailabilityConflicts(admin, studio, practitionerId);
    const format = resolveTimeFormat(studio);
    return {
      ok: true,
      conflicts: rows.map((r) => ({
        date: formatDateInTz(r.startsAt, studio.timezone),
        start: formatTimeInTz(r.startsAt, studio.timezone, format),
        end: formatTimeInTz(r.endsAt, studio.timezone, format),
      })),
    };
  } catch {
    logAvailabilityDbError("availability_conflicts", "read", undefined);
    return { ok: true, conflictsUnchecked: true };
  }
}

function isScheduleEditorRefusal(error: { code?: string; message?: string }): boolean {
  return error.code === "42501" && (error.message ?? "").startsWith("schedule_editor_");
}

function scheduleCommandFailure(data: unknown, fallback: string): string {
  return data === "not_authorized" ? SELF_ONLY_AVAILABILITY_MESSAGE : fallback;
}

async function resolveScopeTarget(
  supabase: SupabaseClient,
  studio: Studio,
  practitionerIdRaw: string,
): Promise<{ ok: true; practitionerId: string | null } | { ok: false; error: string }> {
  if (!practitionerIdRaw) return { ok: true, practitionerId: null };
  if (!practitionerHoursOn(studio)) {
    return {
      ok: false,
      error: "Per-practitioner schedules are not enabled for this studio.",
    };
  }
  const { data } = await supabase
    .from("practitioners")
    .select("id")
    .eq("id", practitionerIdRaw)
    .eq("studio_id", studio.id)
    .eq("active", true)
    .maybeSingle();
  if (!data) return { ok: false, error: "Practitioner not found." };
  return { ok: true, practitionerId: practitionerIdRaw };
}

function validateHours(
  isOpen: boolean,
  open: string | null,
  close: string | null,
): string | null {
  if (!isOpen) return null;
  if (!open || !close) return "Open and close times are required for open days.";
  if (!TIME_RE.test(open) || !TIME_RE.test(close))
    return "Times must be in HH:MM format.";
  if (open >= close) return "Close time must be after open time.";
  return null;
}

export async function upsertScopedDayDefaultAction(
  formData: FormData,
): Promise<AvailabilityActionResult> {
  const requested = trimmed(formData.get("practitioner_id"));
  const gate = await scheduleEditorFor(requested || null);
  if (!gate.ok) return gate;
  const { studio, practitioner } = gate;
  const supabase = await createClient();
  const scope = await resolveScopeTarget(supabase, studio, requested);
  if (!scope.ok) return scope;

  const dow = Number(trimmed(formData.get("day_of_week")));
  if (!Number.isInteger(dow) || dow < 0 || dow > 6)
    return { ok: false, error: "Day of week must be 0–6." };
  const isOpen = trimmed(formData.get("is_open")) === "true";
  const open = nullable(formData.get("open_time"));
  const close = nullable(formData.get("close_time"));
  const hoursError = validateHours(isOpen, open, close);
  if (hoursError) return { ok: false, error: hoursError };

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("upsert_availability_day_locked", {
    p_studio_id: studio.id,
    p_actor_practitioner_id: practitioner.id,
    p_scope_practitioner_id: scope.practitionerId,
    p_day_of_week: dow,
    p_is_open: isOpen,
    p_open_time: isOpen ? open : null,
    p_close_time: isOpen ? close : null,
  });
  if (error || data !== "ok")
    return { ok: false, error: scheduleCommandFailure(data, "Could not save these hours.") };
  revalidateAvailabilityViews();
  return savedWithConflicts(admin, studio, scope.practitionerId);
}

export async function resetPractitionerDayAction(
  formData: FormData,
): Promise<AvailabilityActionResult> {
  const requested = trimmed(formData.get("practitioner_id"));
  const gate = await scheduleEditorFor(requested || null);
  if (!gate.ok) return gate;
  const { studio, practitioner } = gate;
  const supabase = await createClient();
  const scope = await resolveScopeTarget(supabase, studio, requested);
  if (!scope.ok) return scope;
  if (scope.practitionerId === null)
    return { ok: false, error: "Choose a practitioner to reset." };
  const dow = Number(trimmed(formData.get("day_of_week")));
  if (!Number.isInteger(dow) || dow < 0 || dow > 6)
    return { ok: false, error: "Day of week must be 0–6." };

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("delete_availability_day_locked", {
    p_studio_id: studio.id,
    p_actor_practitioner_id: practitioner.id,
    p_scope_practitioner_id: scope.practitionerId,
    p_day_of_week: dow,
  });
  if (error || data !== "ok")
    return { ok: false, error: scheduleCommandFailure(data, "Could not reset this day.") };
  revalidateAvailabilityViews();
  return savedWithConflicts(admin, studio, scope.practitionerId);
}

export async function customizePractitionerWeekAction(
  formData: FormData,
): Promise<AvailabilityActionResult> {
  const requested = trimmed(formData.get("practitioner_id"));
  const gate = await scheduleEditorFor(requested || null);
  if (!gate.ok) return gate;
  const { studio, practitioner } = gate;
  const supabase = await createClient();
  const scope = await resolveScopeTarget(supabase, studio, requested);
  if (!scope.ok) return scope;
  if (scope.practitionerId === null)
    return { ok: false, error: "Choose a practitioner to customize." };

  const { data: studioRows, error: readErr } = await supabase
    .from("studio_availability_default")
    .select("day_of_week, is_open, open_time, close_time")
    .eq("studio_id", studio.id)
    .is("practitioner_id", null);
  if (readErr) return { ok: false, error: "Could not read studio hours." };

  const byDow = new Map(
    (studioRows ?? []).map((r) => [r.day_of_week as number, r]),
  );
  const rows = Array.from({ length: 7 }, (_, dow) => {
    const s = byDow.get(dow);
    return {
      studio_id: studio.id,
      day_of_week: dow,
      practitioner_id: scope.practitionerId,
      is_open: s?.is_open ?? false,
      open_time: s?.is_open ? (s?.open_time ?? null) : null,
      close_time: s?.is_open ? (s?.close_time ?? null) : null,
    };
  });
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("save_weekly_availability_as", {
    p_studio_id: studio.id,
    p_actor_practitioner_id: practitioner.id,
    p_scope_practitioner_id: scope.practitionerId,
    p_days: rows.map((r) => ({
      day_of_week: r.day_of_week,
      is_open: r.is_open,
      open_time: r.open_time,
      close_time: r.close_time,
    })),
  });
  if (error || data !== "ok")
    return { ok: false, error: scheduleCommandFailure(data, "Could not customize the week.") };
  revalidateAvailabilityViews();
  return savedWithConflicts(admin, studio, scope.practitionerId);
}

export async function resetPractitionerWeekAction(
  formData: FormData,
): Promise<AvailabilityActionResult> {
  const requested = trimmed(formData.get("practitioner_id"));
  const gate = await scheduleEditorFor(requested || null);
  if (!gate.ok) return gate;
  const { studio, practitioner } = gate;
  const supabase = await createClient();
  const scope = await resolveScopeTarget(supabase, studio, requested);
  if (!scope.ok) return scope;
  if (scope.practitionerId === null)
    return { ok: false, error: "Choose a practitioner to reset." };

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("delete_availability_day_locked", {
    p_studio_id: studio.id,
    p_actor_practitioner_id: practitioner.id,
    p_scope_practitioner_id: scope.practitionerId,
    p_day_of_week: null,
  });
  if (error || data !== "ok")
    return { ok: false, error: scheduleCommandFailure(data, "Could not reset the week.") };
  revalidateAvailabilityViews();
  return savedWithConflicts(admin, studio, scope.practitionerId);
}

export async function upsertScopedOverrideAction(
  formData: FormData,
): Promise<AvailabilityActionResult> {
  const requested = trimmed(formData.get("practitioner_id"));
  const gate = await scheduleEditorFor(requested || null);
  if (!gate.ok) return gate;
  const { studio, practitioner } = gate;
  const supabase = await createClient();
  const scope = await resolveScopeTarget(supabase, studio, requested);
  if (!scope.ok) return scope;

  const effectiveDate = trimmed(formData.get("effective_date"));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate))
    return { ok: false, error: "A valid date is required." };
  const isOpen = trimmed(formData.get("is_open")) === "true";
  const open = nullable(formData.get("open_time"));
  const close = nullable(formData.get("close_time"));
  const note = nullable(formData.get("note"));
  const hoursError = validateHours(isOpen, open, close);
  if (hoursError) return { ok: false, error: hoursError };

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("upsert_availability_override_locked", {
    p_studio_id: studio.id,
    p_actor_practitioner_id: practitioner.id,
    p_scope_practitioner_id: scope.practitionerId,
    p_effective_date: effectiveDate,
    p_is_open: isOpen,
    p_open_time: isOpen ? open : null,
    p_close_time: isOpen ? close : null,
    p_note: note,
  });
  if (error || data !== "ok")
    return { ok: false, error: scheduleCommandFailure(data, "Could not save this date override.") };
  revalidateAvailabilityViews();
  return savedWithConflicts(admin, studio, scope.practitionerId);
}

export async function resetPractitionerOverrideAction(
  formData: FormData,
): Promise<AvailabilityActionResult> {
  const requested = trimmed(formData.get("practitioner_id"));
  const gate = await scheduleEditorFor(requested || null);
  if (!gate.ok) return gate;
  const { studio, practitioner } = gate;
  const supabase = await createClient();
  const scope = await resolveScopeTarget(supabase, studio, requested);
  if (!scope.ok) return scope;
  if (scope.practitionerId === null)
    return { ok: false, error: "Choose a practitioner to reset." };
  const effectiveDate = trimmed(formData.get("effective_date"));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate))
    return { ok: false, error: "A valid date is required." };

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("delete_availability_override_locked", {
    p_studio_id: studio.id,
    p_actor_practitioner_id: practitioner.id,
    p_id: null,
    p_scope_practitioner_id: scope.practitionerId,
    p_effective_date: effectiveDate,
  });
  if (error || data !== "ok")
    return { ok: false, error: scheduleCommandFailure(data, "Could not reset this date override.") };
  revalidateAvailabilityViews();
  return savedWithConflicts(admin, studio, scope.practitionerId);
}

export async function createBlockoutAction(
  formData: FormData,
): Promise<BlockActionResult> {
  const { studio } = await assertOwnerWithStudio();
  const starts = trimmed(formData.get("starts_on"));
  const ends = trimmed(formData.get("ends_on"));
  const reason = nullable(formData.get("reason"));
  if (!starts || !ends) {
    return { ok: false, error: "Both start and end dates required." };
  }
  if (ends < starts) {
    return { ok: false, error: "End date must be on or after start date." };
  }

  const supabase = await createClient();
  const { error } = await supabase.from("studio_blockouts").insert({
    studio_id: studio.id,
    starts_on: starts,
    ends_on: ends,
    reason,
  });
  if (error) {
    if (error.code === "23P01") {
      const startUtc = utcInstantFromLocal(starts, "00:00", studio.timezone);
      const endDateStr = addDaysToIso(ends, 1);
      const endUtc = utcInstantFromLocal(endDateStr, "00:00", studio.timezone);
      const message = await describeTimedConflict(createAdminClient(), {
        studioId: studio.id,
        tz: studio.timezone,
        format: resolveTimeFormat(studio),
        practitionerId: null,
        startsAt: startUtc.toISOString(),
        endsAt: endUtc.toISOString(),
      });
      return { ok: false, error: message };
    }
    logAvailabilityDbError("create_blockout", "insert", dbErrorCode(error));
    return { ok: false, error: "Could not add this full-day blockout. Please try again." };
  }
  revalidatePath("/settings/availability");
  revalidatePath("/calendar");
  return { ok: true };
}

function addDaysToIso(dateStr: string, n: number): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export async function deleteBlockoutAction(formData: FormData): Promise<ActionResult> {
  const owner = await ownerOrFailure();
  if (!owner.ok) return owner;
  const { studioId } = owner;
  const id = trimmed(formData.get("id"));
  if (!id) return actionFailed("That blockout could not be found. Reload the page and try again.");
  const supabase = await createClient();
  const { error } = await supabase
    .from("studio_blockouts")
    .delete()
    .eq("id", id)
    .eq("studio_id", studioId);
  if (error) {
    logAvailabilityDbError("delete_blockout", "delete", dbErrorCode(error));
    return actionFailed("Could not remove this blockout. Try again, and contact support if it keeps happening.");
  }
  revalidatePath("/settings/availability");
  return ACTION_OK;
}

const TIMED_BLOCK_CATEGORIES = [
  "lunch",
  "break",
  "meeting",
  "emergency",
  "personal",
  "training",
  "admin",
  "other",
] as const;

function buildBlockUtcRange(
  dateStr: string,
  startLocal: string,
  endLocal: string,
  tz: string,
): { startsAt: string; endsAt: string } {
  const start = utcInstantFromLocal(dateStr, startLocal, tz);
  const end = utcInstantFromLocal(dateStr, endLocal, tz);
  return { startsAt: start.toISOString(), endsAt: end.toISOString() };
}

function buildAllDayBlockUtcRange(
  dateStr: string,
  tz: string,
): { startsAt: string; endsAt: string } {
  const start = utcInstantFromLocal(dateStr, "00:00", tz);
  const nextDate = addDaysToIsoLocal(dateStr, 1);
  const end = utcInstantFromLocal(nextDate, "00:00", tz);
  return { startsAt: start.toISOString(), endsAt: end.toISOString() };
}

function addDaysToIsoLocal(dateStr: string, n: number): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export async function createTimedBlockAction(
  formData: FormData,
): Promise<BlockActionResult> {
  const { studio, practitioner } = await assertOwnerWithStudio();
  const dateStr = trimmed(formData.get("date"));
  const allDay = trimmed(formData.get("all_day")).toLowerCase() === "true";
  const startLocal = trimmed(formData.get("start_local"));
  const endLocal = trimmed(formData.get("end_local"));
  const category = trimmed(formData.get("category")).toLowerCase();
  const privateNote = nullable(formData.get("private_note"));

  if (!dateStr) {
    return { ok: false, error: "Date is required." };
  }
  if (!allDay && (!startLocal || !endLocal)) {
    return { ok: false, error: "Date and start/end times are required." };
  }
  const todayLocal = todayInTz(studio.timezone);
  if (dateStr < todayLocal) {
    return { ok: false, error: "Blocked time cannot be created in the past." };
  }
  if (!allDay) {
    if (!TIME_RE.test(startLocal) || !TIME_RE.test(endLocal)) {
      return { ok: false, error: "Times must be in HH:MM format." };
    }
    if (startLocal >= endLocal) {
      return { ok: false, error: "End time must be after start time." };
    }
  }
  if (
    !(TIMED_BLOCK_CATEGORIES as ReadonlyArray<string>).includes(category)
  ) {
    return { ok: false, error: "Invalid category." };
  }

  const { startsAt, endsAt } = allDay
    ? buildAllDayBlockUtcRange(dateStr, studio.timezone)
    : buildBlockUtcRange(dateStr, startLocal, endLocal, studio.timezone);
  if (new Date(endsAt).getTime() <= Date.now()) {
    return { ok: false, error: "Blocked time must end in the future." };
  }

  const scope = resolveSubmittedScope(formData, undefined);

  const supabase = await createClient();
  const { error } = await supabase.from("studio_timed_blocks").insert({
    studio_id: studio.id,
    starts_at: startsAt,
    ends_at: endsAt,
    category,
    private_note: privateNote,
    created_by: practitioner.id,
    practitioner_id: scope,
  });
  if (error) {
    if (error.code === "23P01") {
      const message = await describeTimedConflict(createAdminClient(), {
        studioId: studio.id,
        tz: studio.timezone,
        format: resolveTimeFormat(studio),
        practitionerId: scope,
        startsAt,
        endsAt,
      });
      return { ok: false, error: message };
    }
    const scopeMsg = scopeGuardMessage(error.code);
    if (scopeMsg) return { ok: false, error: scopeMsg };
    logAvailabilityDbError("create_block", "insert", dbErrorCode(error));
    return { ok: false, error: "Could not add this block. Please try again." };
  }
  revalidatePath("/settings/availability");
  revalidatePath("/calendar");
  return { ok: true };
}

export async function updateTimedBlockAction(
  formData: FormData,
): Promise<BlockActionResult> {
  const { studio } = await assertOwnerWithStudio();
  const id = trimmed(formData.get("id"));
  const keepTime = trimmed(formData.get("keep_time")) === "true";
  const allDay = trimmed(formData.get("all_day")).toLowerCase() === "true";
  const dateStr = trimmed(formData.get("date"));
  const startLocal = trimmed(formData.get("start_local"));
  const endLocal = trimmed(formData.get("end_local"));
  const category = trimmed(formData.get("category")).toLowerCase();
  const privateNote = nullable(formData.get("private_note"));
  const expected = readExpectedBlockVersion(formData.get("expected_updated_at"));
  if (expected.kind === "invalid") {
    return { ok: false, error: "This edit could not be checked against the latest version. Reload and try again." };
  }

  if (!id) return { ok: false, error: "Missing block id." };
  const todayLocal = todayInTz(studio.timezone);
  if (!keepTime) {
    if (!dateStr) return { ok: false, error: "Date is required." };
    if (!allDay && (!startLocal || !endLocal)) {
      return { ok: false, error: "Date and start/end times are required." };
    }
    if (dateStr < todayLocal) {
      return { ok: false, error: "Blocked time cannot be created in the past." };
    }
  }
  if (!keepTime && !allDay) {
    if (!TIME_RE.test(startLocal) || !TIME_RE.test(endLocal)) {
      return { ok: false, error: "Times must be in HH:MM format." };
    }
    if (startLocal >= endLocal) {
      return { ok: false, error: "End time must be after start time." };
    }
  }
  if (
    !(TIMED_BLOCK_CATEGORIES as ReadonlyArray<string>).includes(category)
  ) {
    return { ok: false, error: "Invalid category." };
  }

  const typed = keepTime
    ? null
    : allDay
      ? buildAllDayBlockUtcRange(dateStr, studio.timezone)
      : buildBlockUtcRange(dateStr, startLocal, endLocal, studio.timezone);
  if (typed && new Date(typed.endsAt).getTime() <= Date.now()) {
    return { ok: false, error: "Blocked time must end in the future." };
  }

  const supabase = await createClient();
  const { data: existing, error: loadErr } = await supabase
    .from("studio_timed_blocks")
    .select("practitioner_id, updated_at, starts_at, ends_at")
    .eq("id", id)
    .eq("studio_id", studio.id)
    .maybeSingle();
  if (loadErr) {
    logAvailabilityDbError("update_block", "load", dbErrorCode(loadErr));
    return { ok: false, error: "Could not update this block. Please try again." };
  }
  if (!existing) {
    return expected.kind === "present"
      ? { ok: false, error: STALE_BLOCK_MESSAGE, stale: true }
      : { ok: false, error: "Block not found." };
  }
  if (expected.kind === "present" && existing.updated_at !== expected.value) {
    return { ok: false, error: STALE_BLOCK_MESSAGE, stale: true };
  }
  const { startsAt, endsAt } = typed ?? { startsAt: existing.starts_at, endsAt: existing.ends_at };
  if (!typed) {
    if (localDateString(new Date(startsAt), studio.timezone) < todayLocal) {
      return { ok: false, error: "Blocked time cannot be created in the past." };
    }
    if (new Date(endsAt).getTime() <= Date.now()) {
      return { ok: false, error: "Blocked time must end in the future." };
    }
  }
  const scope = resolveSubmittedScope(formData, existing.practitioner_id);

  let update = supabase
    .from("studio_timed_blocks")
    .update({
      ...(typed && { starts_at: startsAt, ends_at: endsAt }),
      category,
      private_note: privateNote,
      practitioner_id: scope,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("studio_id", studio.id);
  if (expected.kind === "present") update = update.eq("updated_at", expected.value);
  const { data: written, error } = await update.select("id");
  if (!error && expected.kind === "present" && (written ?? []).length === 0) {
    return { ok: false, error: STALE_BLOCK_MESSAGE, stale: true };
  }
  if (error) {
    if (error.code === "23P01") {
      const message = await describeTimedConflict(createAdminClient(), {
        studioId: studio.id,
        tz: studio.timezone,
        format: resolveTimeFormat(studio),
        practitionerId: scope,
        startsAt,
        endsAt,
        exclude: { kind: "timed_block", id },
      });
      return { ok: false, error: message };
    }
    const scopeMsg = scopeGuardMessage(error.code);
    if (scopeMsg) return { ok: false, error: scopeMsg };
    logAvailabilityDbError("update_block", "update", dbErrorCode(error));
    return { ok: false, error: "Could not update this block. Please try again." };
  }
  revalidatePath("/settings/availability");
  revalidatePath("/calendar");
  return { ok: true };
}

export async function deleteTimedBlockAction(
  formData: FormData,
): Promise<BlockActionResult> {
  const { studio } = await assertOwnerWithStudio();
  const id = trimmed(formData.get("id"));
  if (!id) return { ok: false, error: "Missing block id." };
  const expected = readExpectedBlockVersion(formData.get("expected_updated_at"));
  if (expected.kind === "invalid") {
    return { ok: false, error: "This delete could not be checked against the latest version. Reload and try again." };
  }
  const supabase = await createClient();
  let del = supabase
    .from("studio_timed_blocks")
    .delete()
    .eq("id", id)
    .eq("studio_id", studio.id);
  if (expected.kind === "present") del = del.eq("updated_at", expected.value);
  const { data: deleted, error } = await del.select("id");
  if (error) {
    logAvailabilityDbError("delete_block", "delete", dbErrorCode(error));
    return { ok: false, error: "Could not delete this block. Please try again." };
  }
  if (expected.kind === "present" && (deleted ?? []).length === 0) {
    const { data: still, error: checkErr } = await supabase
      .from("studio_timed_blocks")
      .select("id")
      .eq("id", id)
      .eq("studio_id", studio.id)
      .maybeSingle();
    if (checkErr) {
      logAvailabilityDbError("delete_block", "recheck", dbErrorCode(checkErr));
      return { ok: false, error: "Could not delete this block. Please try again." };
    }
    if (still) return { ok: false, error: STALE_BLOCK_MESSAGE, stale: true };
  }
  revalidatePath("/settings/availability");
  revalidatePath("/calendar");
  return { ok: true };
}

const RECURRING_BREAK_LABEL_MAX_LENGTH = 60;

function parseDaysOfWeek(value: FormDataEntryValue | null): number[] {
  const raw = trimmed(value);
  if (!raw) return [];
  const parts = raw.split(",").map((p) => Number(p.trim()));
  const unique: number[] = [];
  for (const n of parts) {
    if (!Number.isFinite(n) || n < 0 || n > 6) return [];
    if (!unique.includes(n)) unique.push(n);
  }
  unique.sort((a, b) => a - b);
  return unique;
}

function horizonEndDateInStudioTz(tz: string): string {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const [y, m, d] = today.split("-").map(Number);
  const noon = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  noon.setUTCDate(noon.getUTCDate() + maxPublicBookingHorizonDays() + 14);
  return `${noon.getUTCFullYear()}-${String(noon.getUTCMonth() + 1).padStart(2, "0")}-${String(noon.getUTCDate()).padStart(2, "0")}`;
}

const RECURRING_BREAK_CONFLICT_MESSAGE =
  "This recurring break overlaps an existing appointment, blocked period, or full-day blockout. Edit or remove the conflicting item first, then try again.";

export async function createRecurringBreakRuleAction(
  formData: FormData,
): Promise<BlockActionResult> {
  const scope = resolveSubmittedScope(formData, undefined);
  const gate = await scheduleEditorFor(scope);
  if (!gate.ok) return gate;
  const { studio, practitioner } = gate;
  const label = trimmed(formData.get("label"));
  const days = parseDaysOfWeek(formData.get("days_of_week"));
  const startLocal = trimmed(formData.get("start_local"));
  const endLocal = trimmed(formData.get("end_local"));
  const active = trimmed(formData.get("active")) !== "false";

  if (label.length === 0) {
    return { ok: false, error: "Label is required." };
  }
  if (label.length > RECURRING_BREAK_LABEL_MAX_LENGTH) {
    return {
      ok: false,
      error: `Label must be ${RECURRING_BREAK_LABEL_MAX_LENGTH} characters or fewer.`,
    };
  }
  if (days.length === 0) {
    return { ok: false, error: "Pick at least one weekday." };
  }
  if (!TIME_RE.test(startLocal) || !TIME_RE.test(endLocal)) {
    return { ok: false, error: "Times must be in HH:MM format." };
  }
  if (startLocal >= endLocal) {
    return { ok: false, error: "End time must be after start time." };
  }

  const horizonEnd = horizonEndDateInStudioTz(studio.timezone);
  const admin = createAdminClient();
  const { error } = await admin.rpc(
    "create_recurring_break_rule_as",
    {
      p_studio_id: studio.id,
      p_actor_practitioner_id: practitioner.id,
      p_label: label,
      p_days_of_week: days,
      p_start_local_time: startLocal,
      p_end_local_time: endLocal,
      p_active: active,
      p_horizon_end: horizonEnd,
      p_practitioner_id: scope,
    },
  );
  if (error) {
    if (error.code === "23P01") {
      const message = await describeRecurringConflict(admin, {
        studioId: studio.id,
        tz: studio.timezone,
        format: resolveTimeFormat(studio),
        practitionerId: scope,
        days,
        startLocal,
        endLocal,
        horizonEnd,
      });
      return { ok: false, error: message };
    }
    if (isScheduleEditorRefusal(error)) return { ok: false, error: SELF_ONLY_AVAILABILITY_MESSAGE };
    const scopeMsg = scopeGuardMessage(error.code);
    if (scopeMsg) return { ok: false, error: scopeMsg };
    logAvailabilityDbError("create_recurring", "rpc", dbErrorCode(error));
    return { ok: false, error: "Could not add this recurring break. Please try again." };
  }
  revalidateAvailabilityViews();
  return { ok: true };
}

export async function updateRecurringBreakRuleAction(
  formData: FormData,
): Promise<BlockActionResult> {
  const { studio, practitioner } = await getCurrentPractitionerWithStudio();
  const id = trimmed(formData.get("id"));
  const label = trimmed(formData.get("label"));
  const days = parseDaysOfWeek(formData.get("days_of_week"));
  const startLocal = trimmed(formData.get("start_local"));
  const endLocal = trimmed(formData.get("end_local"));
  const active = trimmed(formData.get("active")) !== "false";

  if (!id) return { ok: false, error: "Missing rule id." };
  if (label.length === 0) {
    return { ok: false, error: "Label is required." };
  }
  if (label.length > RECURRING_BREAK_LABEL_MAX_LENGTH) {
    return {
      ok: false,
      error: `Label must be ${RECURRING_BREAK_LABEL_MAX_LENGTH} characters or fewer.`,
    };
  }
  if (days.length === 0) {
    return { ok: false, error: "Pick at least one weekday." };
  }
  if (!TIME_RE.test(startLocal) || !TIME_RE.test(endLocal)) {
    return { ok: false, error: "Times must be in HH:MM format." };
  }
  if (startLocal >= endLocal) {
    return { ok: false, error: "End time must be after start time." };
  }

  const supabase = await createClient();
  const { data: existing, error: loadErr } = await supabase
    .from("studio_recurring_break_rules")
    .select("practitioner_id")
    .eq("id", id)
    .eq("studio_id", studio.id)
    .maybeSingle();
  if (loadErr) {
    logAvailabilityDbError("update_recurring", "load", dbErrorCode(loadErr));
    return { ok: false, error: "Could not update this recurring break. Please try again." };
  }
  if (!existing) return { ok: false, error: "Rule not found." };
  const scope = resolveSubmittedScope(formData, existing.practitioner_id);
  if (
    !scheduleEditorAllowed(practitioner, existing.practitioner_id ?? null) ||
    !scheduleEditorAllowed(practitioner, scope)
  ) {
    return { ok: false, error: SELF_ONLY_AVAILABILITY_MESSAGE };
  }

  const horizonEnd = horizonEndDateInStudioTz(studio.timezone);
  const admin = createAdminClient();
  const { error } = await admin.rpc(
    "update_recurring_break_rule_as",
    {
      p_rule_id: id,
      p_studio_id: studio.id,
      p_actor_practitioner_id: practitioner.id,
      p_label: label,
      p_days_of_week: days,
      p_start_local_time: startLocal,
      p_end_local_time: endLocal,
      p_active: active,
      p_horizon_end: horizonEnd,
      p_practitioner_id: scope,
    },
  );
  if (error) {
    if (error.code === "23P01") {
      const message = await describeRecurringConflict(admin, {
        studioId: studio.id,
        tz: studio.timezone,
        format: resolveTimeFormat(studio),
        practitionerId: scope,
        days,
        startLocal,
        endLocal,
        horizonEnd,
        excludeRuleId: id,
      });
      return { ok: false, error: message };
    }
    if (error.code === "23514") {
      return {
        ok: false,
        error:
          "This break is assigned to a practitioner who is no longer active. Reassign it before enabling it.",
      };
    }
    if (isScheduleEditorRefusal(error)) return { ok: false, error: SELF_ONLY_AVAILABILITY_MESSAGE };
    const scopeMsg = scopeGuardMessage(error.code);
    if (scopeMsg) return { ok: false, error: scopeMsg };
    logAvailabilityDbError("update_recurring", "rpc", dbErrorCode(error));
    return { ok: false, error: "Could not update this recurring break. Please try again." };
  }
  revalidateAvailabilityViews();
  return { ok: true };
}

export async function toggleRecurringBreakRuleActiveAction(
  formData: FormData,
): Promise<BlockActionResult> {
  const { studio, practitioner } = await getCurrentPractitionerWithStudio();
  const id = trimmed(formData.get("id"));
  const active = trimmed(formData.get("active")) === "true";
  if (!id) return { ok: false, error: "Missing rule id." };

  const supabase = await createClient();
  const { data: rule, error: lookupErr } = await supabase
    .from("studio_recurring_break_rules")
    .select("label, days_of_week, start_local_time, end_local_time, practitioner_id")
    .eq("id", id)
    .eq("studio_id", studio.id)
    .maybeSingle();
  if (lookupErr) {
    logAvailabilityDbError("toggle_recurring", "load", dbErrorCode(lookupErr));
    return { ok: false, error: "Could not update this recurring break. Please try again." };
  }
  if (!rule) return { ok: false, error: "Rule not found." };
  const scope = rule.practitioner_id ?? null;
  if (!scheduleEditorAllowed(practitioner, scope)) {
    return { ok: false, error: SELF_ONLY_AVAILABILITY_MESSAGE };
  }

  const horizonEnd = horizonEndDateInStudioTz(studio.timezone);
  const admin = createAdminClient();
  const { error } = await admin.rpc(
    "update_recurring_break_rule_as",
    {
      p_rule_id: id,
      p_studio_id: studio.id,
      p_actor_practitioner_id: practitioner.id,
      p_label: rule.label,
      p_days_of_week: rule.days_of_week,
      p_start_local_time: rule.start_local_time,
      p_end_local_time: rule.end_local_time,
      p_active: active,
      p_horizon_end: horizonEnd,
      p_practitioner_id: scope,
    },
  );
  if (error) {
    if (error.code === "23P01") {
      const message = await describeRecurringConflict(admin, {
        studioId: studio.id,
        tz: studio.timezone,
        format: resolveTimeFormat(studio),
        practitionerId: scope,
        days: rule.days_of_week,
        startLocal: String(rule.start_local_time).slice(0, 5),
        endLocal: String(rule.end_local_time).slice(0, 5),
        horizonEnd,
        excludeRuleId: id,
      });
      return { ok: false, error: message };
    }
    if (error.code === "23514") {
      return {
        ok: false,
        error:
          "This break is assigned to a practitioner who is no longer active. Reassign it before enabling it.",
      };
    }
    if (isScheduleEditorRefusal(error)) return { ok: false, error: SELF_ONLY_AVAILABILITY_MESSAGE };
    logAvailabilityDbError("toggle_recurring", "rpc", dbErrorCode(error));
    return { ok: false, error: "Could not update this recurring break. Please try again." };
  }
  revalidateAvailabilityViews();
  return { ok: true };
}

export async function deleteRecurringBreakRuleAction(
  formData: FormData,
): Promise<BlockActionResult> {
  const { studio, practitioner } = await getCurrentPractitionerWithStudio();
  const id = trimmed(formData.get("id"));
  if (!id) return { ok: false, error: "Missing rule id." };
  if (practitioner.role !== "owner") {
    const supabase = await createClient();
    const { data: rule, error: ruleErr } = await supabase
      .from("studio_recurring_break_rules")
      .select("practitioner_id")
      .eq("id", id)
      .eq("studio_id", studio.id)
      .maybeSingle();
    if (ruleErr) {
      logAvailabilityDbError("delete_recurring", "read", dbErrorCode(ruleErr));
      return { ok: false, error: "Could not remove this break. Try again, and contact support if it keeps happening." };
    }
    if (!scheduleEditorAllowed(practitioner, rule?.practitioner_id ?? null)) {
      return { ok: false, error: SELF_ONLY_AVAILABILITY_MESSAGE };
    }
  }

  const admin = createAdminClient();
  const { error } = await admin.rpc("delete_recurring_break_rule_as", {
    p_rule_id: id,
    p_studio_id: studio.id,
    p_actor_practitioner_id: practitioner.id,
  });
  if (error) {
    if (isScheduleEditorRefusal(error)) return { ok: false, error: SELF_ONLY_AVAILABILITY_MESSAGE };
    logAvailabilityDbError("delete_recurring", "rpc", dbErrorCode(error));
    return { ok: false, error: "Could not delete this recurring break. Please try again." };
  }
  revalidateAvailabilityViews();
  return { ok: true };
}

export async function setPractitionerHoursEnabledAction(
  formData: FormData,
): Promise<AvailabilityActionResult> {
  const gate = await ownerOrFailure();
  if (!gate.ok) return gate;
  const raw = trimmed(formData.get("enabled"));
  if (raw !== "true" && raw !== "false") {
    return { ok: false, error: "Reload the page and try again." };
  }
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("set_practitioner_hours_enabled", {
    p_studio_id: gate.studioId,
    p_actor_practitioner_id: gate.practitionerId,
    p_enabled: raw === "true",
  });
  if (error || data !== "ok") {
    if (error) logAvailabilityDbError("set_practitioner_hours", "rpc", dbErrorCode(error));
    return {
      ok: false,
      error: data === "not_authorized"
        ? "Only the studio owner can change availability."
        : "Could not change this setting. Try again.",
    };
  }
  revalidateAvailabilityViews();
  return { ok: true };
}
