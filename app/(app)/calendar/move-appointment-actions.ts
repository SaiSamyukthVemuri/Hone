"use server";

import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { observePermission } from "@/lib/permissions/observe-permission";
import {
  getAvailableSlots,
  filterFutureSlots,
  INTERNAL_SLOT_PACKING,
} from "@/lib/booking/slots";
import { localDateString, resolveTimeFormat } from "@/lib/booking/tz";
import { appointmentStartFromLocal } from "@/lib/booking/local-time-policy";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { notifyAppointmentMoved, type MoveNotificationStatus } from "@/lib/email/notify-appointment-moved";
import { moveReminderNotice } from "@/lib/calendar/move-reminder-notice";
import { dbErrorCode } from "@/lib/logging/error-class";
import { checkSameDay, SAME_DAY_FALLBACK_ERROR, type SameDayWarning } from "@/lib/booking/same-day";
import { ARCHIVED_CLIENT_BOOKING_MESSAGE, isArchivedClient } from "@/lib/clients/archive-guard";

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;
function isValidInstant(s: unknown): s is string {
  return typeof s === "string" && s.length > 0 && !Number.isNaN(new Date(s).getTime());
}

export type MoveSlot = { start: string; end: string; label: string };
export type MovePractitionerOption = { id: string; displayName: string };
export type LoadMoveSlotsResult =
  | {
      ok: true;
      slots: MoveSlot[];
      canUseCustomTime: boolean;
      reassignEnabled: boolean;
      eligiblePractitioners: MovePractitionerOption[];
      currentPractitionerId: string | null;
      currentPractitionerValid: boolean;
      holderMustBeValid: boolean;
    }
  | { ok: false; error: string };

async function loadEligiblePractitioners(
  admin: SupabaseClient,
  studioId: string,
  serviceId: string | null,
): Promise<MovePractitionerOption[] | null> {
  let ids: string[] | null = null;
  if (serviceId) {
    const { data, error } = await admin
      .from("service_practitioners")
      .select("practitioner_id")
      .eq("service_id", serviceId)
      .eq("studio_id", studioId);
    if (error) return null;
    ids = (data ?? []).map((r) => r.practitioner_id as string);
    if (ids.length === 0) return [];
  }
  const base = admin
    .from("practitioners")
    .select("id, display_name")
    .eq("studio_id", studioId)
    .eq("active", true);
  const { data, error } = ids ? await base.in("id", ids) : await base;
  if (error) return null;
  return (data ?? [])
    .map((p) => ({ id: p.id as string, displayName: p.display_name as string }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

function studioRow(studio: {
  id: string;
  timezone: string;
  default_appointment_duration_minutes: number;
  buffer_minutes: number;
  practitioner_capacity_enabled?: boolean;
}) {
  return {
    id: studio.id,
    timezone: studio.timezone,
    default_appointment_duration_minutes: studio.default_appointment_duration_minutes,
    buffer_minutes: studio.buffer_minutes,
    practitioner_capacity_enabled: studio.practitioner_capacity_enabled,
  };
}

export async function loadMoveSlotsAction(input: {
  appointmentId: string;
  localDate: string;
  targetPractitionerId?: string | null;
}): Promise<LoadMoveSlotsResult> {
  const appointmentId = typeof input?.appointmentId === "string" ? input.appointmentId : "";
  const localDate = typeof input?.localDate === "string" ? input.localDate : "";
  const requestedTarget =
    typeof input?.targetPractitionerId === "string" && UUID_RE.test(input.targetPractitionerId)
      ? input.targetPractitionerId
      : null;
  if (!UUID_RE.test(appointmentId) || !DATE_RE.test(localDate)) {
    return { ok: false, error: "Invalid request." };
  }

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  const canUseCustomTime = practitioner.role === "owner";
  const { createAdminClient } = await import("@/lib/supabase/admin-server");
  const admin = createAdminClient();

  const { data: appt } = await admin
    .from("appointments")
    .select("id, studio_id, status, starts_at, duration_minutes, practitioner_id, service_id")
    .eq("id", appointmentId)
    .eq("studio_id", studio.id)
    .maybeSingle();
  if (!appt) return { ok: false, error: "Appointment not found." };
  if (appt.status !== "confirmed" || new Date(appt.starts_at).getTime() <= Date.now()) {
    return { ok: false, error: "This appointment can no longer be moved." };
  }

  const reassignEnabled = practitioner.role === "owner";
  const eligibilityServiceId = studio.practitioner_capacity_enabled === true ? (appt.service_id ?? null) : null;
  let eligible: MovePractitionerOption[] = [];
  let currentValid = true;
  if (reassignEnabled) {
    const loaded = await loadEligiblePractitioners(admin, studio.id, eligibilityServiceId);
    if (loaded === null) {
      return { ok: false, error: "Could not load practitioners. Please try again." };
    }
    eligible = loaded;
    currentValid = eligible.some((p) => p.id === appt.practitioner_id);
  }

  let slotTarget: string | null = appt.practitioner_id;
  if (reassignEnabled) {
    if (requestedTarget) {
      if (!eligible.some((p) => p.id === requestedTarget)) {
        return { ok: false, error: "That practitioner isn't available." };
      }
      slotTarget = requestedTarget;
    } else if (!currentValid && studio.practitioner_capacity_enabled === true) {
      slotTarget = null;
    }
  }

  let slots: MoveSlot[];
  try {
    slots = slotTarget
      ? filterFutureSlots(
          await getAvailableSlots(
            admin,
            studioRow(studio),
            localDate,
            appt.duration_minutes,
            { sourceKind: "appointment", sourceId: appointmentId },
            slotTarget,
            INTERNAL_SLOT_PACKING,
          ),
        ).map((s) => ({ start: s.start, end: s.end, label: s.startLabel }))
      : [];
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    const { message } = err;
    if (!message.startsWith("availability_read_failed:")) throw err;
    console.error("move_slots_availability_read_failed");
    return { ok: false, error: "Could not load available times." };
  }

  return {
    ok: true,
    slots,
    canUseCustomTime,
    reassignEnabled,
    eligiblePractitioners: eligible,
    currentPractitionerId: appt.practitioner_id,
    currentPractitionerValid: currentValid,
    holderMustBeValid: studio.practitioner_capacity_enabled === true,
  };
}

export type MoveResultKind = "moved" | "reassigned" | "moved_and_reassigned";
export type MoveAppointmentResult =
  | {
      ok: true;
      appointmentId: string;
      startsAt: string;
      endsAt: string;
      resultKind: MoveResultKind;
      notificationStatus: MoveNotificationStatus;
      message: string;
      reminderNotice: string | null;
    }
  | { ok: false; error: string; code?: "conflict" | "stale" | "no_change" }
  | { ok: false; error: string; code: "same_day"; sameDay: SameDayWarning };

export type MoveMode = "available_slot" | "custom_time";

function startOfMinute(iso: string): Date {
  return new Date(Math.floor(Date.parse(iso) / 60_000) * 60_000);
}

export async function moveAppointmentAction(input: {
  appointmentId: string;
  expectedStartsAt: string;
  expectedEndsAt: string;
  localDate: string;
  localTime?: string;
  occurrence?: string | null;
  slotStartsAt?: string;
  mode: MoveMode;
  outsideAvailabilityConfirmed: boolean;
  targetPractitionerId?: string | null;
  expectedPractitionerId?: string | null;
  sameDayAck?: string | null;
}): Promise<MoveAppointmentResult> {
  const appointmentId = typeof input?.appointmentId === "string" ? input.appointmentId : "";
  const { expectedStartsAt, expectedEndsAt, localDate, localTime: typedTime, occurrence, slotStartsAt } = input ?? {};
  const mode = input?.mode;
  const requestedTarget =
    typeof input?.targetPractitionerId === "string" && UUID_RE.test(input.targetPractitionerId)
      ? input.targetPractitionerId
      : null;
  const outsideAvailabilityConfirmed = input?.outsideAvailabilityConfirmed === true;
  if (mode !== "available_slot" && mode !== "custom_time") {
    return { ok: false, error: "Invalid request." };
  }
  if (
    !UUID_RE.test(appointmentId) ||
    !isValidInstant(expectedStartsAt) ||
    !isValidInstant(expectedEndsAt) ||
    typeof localDate !== "string" || !DATE_RE.test(localDate) ||
    (slotStartsAt === undefined
      ? typeof typedTime !== "string" || !TIME_RE.test(typedTime)
      : mode !== "available_slot" || !isValidInstant(slotStartsAt))
  ) {
    return { ok: false, error: "Invalid request." };
  }

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  const { createAdminClient } = await import("@/lib/supabase/admin-server");
  const admin = createAdminClient();

  const { data: appt } = await admin
    .from("appointments")
    .select("id, status, starts_at, client_id, duration_minutes, practitioner_id, service_id, client:clients!appointments_client_same_studio_fk(archived_at)")
    .eq("id", appointmentId)
    .eq("studio_id", studio.id)
    .maybeSingle();
  if (!appt) return { ok: false, error: "Appointment not found." };
  if (appt.status !== "confirmed" || new Date(appt.starts_at).getTime() <= Date.now()) {
    return { ok: false, error: "This appointment can no longer be moved." };
  }

  let observeClient: Promise<Awaited<ReturnType<typeof createClient>>> | undefined;
  const observeDb = () => (observeClient ??= createClient());
  observePermission(observeDb, studio.id, practitioner.role, { key: "appt.move", appointmentId });
  if (requestedTarget && requestedTarget !== appt.practitioner_id) {
    observePermission(observeDb, studio.id, practitioner.role, { key: "appt.reassign" });
  }

  if (mode === "custom_time") {
    if (practitioner.role !== "owner") {
      return { ok: false, error: "Only the studio owner can move appointments outside regular availability." };
    }
    if (!outsideAvailabilityConfirmed) {
      return { ok: false, error: "Confirm that you want to override regular availability." };
    }
  }

  // Constraint: an older page sends no expected practitioner, so the one it shows stands in for it.
  const openedWith =
    input.expectedPractitionerId === undefined ? (requestedTarget ?? appt.practitioner_id) : input.expectedPractitionerId;
  if (openedWith !== appt.practitioner_id) {
    return {
      ok: false,
      code: "stale",
      error: "This appointment was given to another practitioner after you opened it. Refresh the page and try again.",
    };
  }

  let target: string | null = null;
  const reassignEnabled = practitioner.role === "owner";
  if (reassignEnabled && requestedTarget && requestedTarget !== appt.practitioner_id) {
    const eligible = await loadEligiblePractitioners(
      admin,
      studio.id,
      studio.practitioner_capacity_enabled === true ? (appt.service_id ?? null) : null,
    );
    if (eligible === null) {
      return { ok: false, error: "We couldn't move the appointment. Please try again." };
    }
    if (!eligible.some((p) => p.id === requestedTarget)) {
      return { ok: false, error: "That practitioner isn't available for this appointment." };
    }
    target = requestedTarget;
  }
  const slotTarget = target ?? appt.practitioner_id;

  let appOrigin: string;
  try {
    appOrigin = getRequiredAppOrigin();
  } catch {
    return { ok: false, error: "We couldn't move the appointment. Please try again." };
  }

  const choice = slotStartsAt
    ? { ok: true as const, instant: startOfMinute(slotStartsAt) }
    : appointmentStartFromLocal(localDate, typedTime!, studio.timezone, resolveTimeFormat(studio), occurrence);
  if (choice && !choice.ok) return { ok: false, error: choice.error };
  const newStart = choice?.instant;
  if (!newStart || newStart.getTime() <= Date.now()) {
    return { ok: false, error: "Choose a valid future time." };
  }
  if (isArchivedClient(appt.client) && newStart.getTime() !== startOfMinute(appt.starts_at).getTime()) {
    return { ok: false, error: ARCHIVED_CLIENT_BOOKING_MESSAGE };
  }

  if (mode === "available_slot") {
    try {
      const offered = filterFutureSlots(
        await getAvailableSlots(
          admin,
          studioRow(studio),
          localDate,
          appt.duration_minutes,
          { sourceKind: "appointment", sourceId: appointmentId },
          slotTarget,
          INTERNAL_SLOT_PACKING,
        ),
      );
      const targetMs = newStart.getTime();
      const isOffered = offered.some((s) => startOfMinute(s.start).getTime() === targetMs);
      if (!isOffered) {
        return { ok: false, code: "conflict", error: "That time is no longer available. Choose another time." };
      }
    } catch (err) {
      if (!(err instanceof Error)) throw err;
      const { message } = err;
      if (!message.startsWith("availability_read_failed:")) throw err;
      console.error("move_appointment_advisory_read_failed");
      return { ok: false, error: "We couldn't move the appointment. Please try again." };
    }
  }

  if (appt.client_id && localDateString(new Date(appt.starts_at), studio.timezone) !== localDate) {
    const rls = await observeDb().catch(() => null);
    const sameDay = rls
      ? await checkSameDay(rls, {
          studioId: studio.id,
          clientId: appt.client_id,
          timezone: studio.timezone,
          timeFormat: resolveTimeFormat(studio),
          proposedStart: newStart,
          durationMinutes: appt.duration_minutes,
          excludeAppointmentId: appointmentId,
          ack: typeof input.sameDayAck === "string" ? input.sameDayAck : null,
        })
      : { kind: "proceed" as const };
    if (sameDay.kind === "warn") {
      return { ok: false, code: "same_day", error: SAME_DAY_FALLBACK_ERROR, sameDay: sameDay.warning };
    }
  }

  const { data: rows, error } = await admin.rpc("move_or_reassign_appointment", {
    p_appointment_id: appointmentId,
    p_studio_id: studio.id,
    p_actor_practitioner_id: practitioner.id,
    p_target_practitioner_id: target,
    p_expected_starts_at: expectedStartsAt,
    p_expected_ends_at: expectedEndsAt,
    p_new_starts_at: newStart.toISOString(),
    p_allow_outside_availability: mode === "custom_time",
  });

  if (error) {
    if ((error as { code?: string }).code === "23P01") {
      return { ok: false, code: "conflict", error: "This time overlaps another appointment or a block. Choose a different time." };
    }
    if ((error as { code?: string }).code === "HB001") {
      return { ok: false, code: "conflict", error: "That time is no longer available. Choose another time." };
    }
    console.error(JSON.stringify({ event: "move_appointment_rpc_error", code: dbErrorCode(error) }));
    return { ok: false, error: "We couldn't move the appointment. Please try again." };
  }

  const row = (Array.isArray(rows) ? rows[0] : rows) as
    | { result: string; new_starts_at: string; new_ends_at: string }
    | undefined;
  switch (row?.result) {
    case "moved":
      break;
    case "no_change":
      return { ok: false, code: "no_change", error: "Choose a different appointment time." };
    case "stale_appointment":
      return { ok: false, code: "stale", error: "This appointment changed in another window. Refresh and try again." };
    case "not_authorized":
      return { ok: false, error: "You're not allowed to move this appointment." };
    case "appointment_not_found":
      return { ok: false, error: "Appointment not found." };
    case "appointment_not_movable":
      return { ok: false, error: "This appointment can no longer be moved." };
    case "invalid_time":
      return { ok: false, error: "Choose a valid future time." };
    case "reassigned":
    case "moved_and_reassigned":
      break;
    case "invalid_practitioner":
      return { ok: false, error: "That practitioner isn't available for this appointment." };
    case "not_eligible":
      return { ok: false, error: "That practitioner isn't set up for this service." };
    case "outside_availability":
      return { ok: false, error: "That time is outside the practitioner's availability. Choose another time." };
    case "buffer_conflict":
      return { ok: false, code: "conflict", error: "That time is within the buffer around another appointment. Choose another time." };
    case "practitioner_closed":
      return { ok: false, error: "That practitioner isn't working at that time. Choose another time." };
    case "booking_paused":
      return { ok: false, error: "Changes are paused for this studio right now." };
    case "practitioner_reassignment_required":
      return {
        ok: false,
        error:
          "This appointment's practitioner is no longer active or eligible. Reassign it to an active practitioner to move it.",
      };
    default:
      return { ok: false, error: "We couldn't move the appointment. Please try again." };
  }

  const resultKind: MoveResultKind =
    row.result === "reassigned"
      ? "reassigned"
      : row.result === "moved_and_reassigned"
        ? "moved_and_reassigned"
        : "moved";

  const notificationStatus = await notifyAppointmentMoved(admin, {
    appointmentId,
    studioId: studio.id,
    appOrigin,
    resultKind,
  });
  const reminderNotice =
    resultKind === "reassigned" || !appt.client_id
      ? null
      : await moveReminderNotice(admin, {
          studioId: studio.id,
          appointmentId,
          clientId: appt.client_id,
          newStartsAt: row.new_starts_at,
        });

  revalidatePath("/calendar");
  revalidatePath("/calendar/upcoming");
  revalidatePath(`/calendar/${appointmentId}`);
  if (appt.client_id) revalidatePath(`/clients/${appt.client_id}`);
  revalidatePath("/dashboard");

  const verb =
    resultKind === "reassigned"
      ? "reassigned"
      : resultKind === "moved_and_reassigned"
        ? "moved and reassigned"
        : "moved";
  return {
    ok: true,
    appointmentId,
    startsAt: row.new_starts_at,
    endsAt: row.new_ends_at,
    resultKind,
    notificationStatus,
    message:
      notificationStatus === "degraded"
        ? `Appointment ${verb}, but the client notification could not be delivered.`
        : `Appointment ${verb}.`,
    reminderNotice,
  };
}
