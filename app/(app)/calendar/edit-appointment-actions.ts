"use server";

import { revalidatePath } from "next/cache";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { observePermission } from "@/lib/permissions/observe-permission";
import { isRealLocalDate } from "@/lib/business-analytics/period";
import { checkSameDay, SAME_DAY_FALLBACK_ERROR, type SameDayWarning } from "@/lib/booking/same-day";
import { localDateString, resolveTimeFormat, todayInTz, type TimeFormat } from "@/lib/booking/tz";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { notifyAppointmentMoved, type MoveNotificationStatus } from "@/lib/email/notify-appointment-moved";
import { moveReminderNotice } from "@/lib/calendar/move-reminder-notice";
import { dbErrorCode } from "@/lib/logging/error-class";
import { ARCHIVED_CLIENT_BOOKING_MESSAGE, isArchivedClient } from "@/lib/clients/archive-guard";
import {
  EDIT_NOTES_MAX,
  EDIT_UNCONFIRMED,
  editNotificationPlan,
  editRefusal,
  editSameDayCheckNeeded,
  editStart,
  type EditField,
  type EditRefusalCode,
} from "@/lib/appointments/edit-appointment";
import { notesFingerprint } from "@/lib/appointments/notes-fingerprint";
import { editOpenSlots, startIsOffered, studioDayBlockedOut, studioWideEditVerdict } from "@/lib/appointments/edit-availability";
import type { AuthoritativeCustomPricingInput } from "@/lib/billing/session-payment-amount";
import { clientDisplayName } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function isInstant(s: unknown): s is string {
  return typeof s === "string" && s.length > 0 && !Number.isNaN(new Date(s).getTime());
}

export type EditServiceOption = {
  id: string;
  name: string;
  staffOnly: boolean;
  defaultDurationMinutes: number;
  priceCents: number | null;
  practitionerIds: string[] | null;
};
export type EditPractitionerOption = { id: string; displayName: string };

export type EditAppointmentContext = {
  appointment: {
    id: string;
    startsAt: string;
    endsAt: string;
    durationMinutes: number;
    serviceId: string | null;
    practitionerId: string | null;
    notes: string | null;
    notesFingerprint: string;
    clientName: string | null;
  };
  timezone: string;
  timeFormat: TimeFormat;
  today: string;
  isOwner: boolean;
  practitionerRequired: boolean;
  services: EditServiceOption[];
  practitioners: EditPractitionerOption[];
  customPricing: AuthoritativeCustomPricingInput[] | null;
  shapeLockedReason: string | null;
};

export type LoadEditAppointmentResult = { ok: true; context: EditAppointmentContext } | { ok: false; error: string };

const NOT_EDITABLE = "This appointment has started, finished or been cancelled, so it can no longer be edited.";

export async function loadEditAppointmentAction(input: { appointmentId: string; showPrices?: boolean }): Promise<LoadEditAppointmentResult> {
  const appointmentId = typeof input?.appointmentId === "string" ? input.appointmentId : "";
  if (!UUID_RE.test(appointmentId)) return { ok: false, error: "Invalid request." };

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  const isOwner = practitioner.role === "owner";
  // Security: the dashboard must never receive money, so prices are sent only when a screen asks.
  const withPrices = isOwner && input.showPrices === true;
  const { createAdminClient } = await import("@/lib/supabase/admin-server");
  const admin = createAdminClient();

  const { data: apptData, error } = await readWithPreferredName((includePreferred) => {
    const columns: string = `id, client_id, status, starts_at, ends_at, duration_minutes, service_id, practitioner_id, notes, client:clients(${preferredNameColumn(includePreferred)}name)`;
    return admin.from("appointments").select(columns).eq("id", appointmentId).eq("studio_id", studio.id).maybeSingle();
  });
  const appt = apptData as unknown as {
    id: string;
    client_id: string;
    status: string;
    starts_at: string;
    ends_at: string;
    duration_minutes: number;
    service_id: string | null;
    practitioner_id: string | null;
    notes: string | null;
    client: unknown;
  } | null;
  if (error) return { ok: false, error: "Could not load this appointment. Please try again." };
  if (!appt) return { ok: false, error: "Appointment not found." };
  if (!isOwner && appt.practitioner_id !== practitioner.id) {
    return { ok: false, error: "You can edit only your own appointments." };
  }
  if (appt.status !== "confirmed" || new Date(appt.starts_at).getTime() <= Date.now()) {
    return { ok: false, error: NOT_EDITABLE };
  }

  const [svcRes, prRes, linkRes, blockRes, settledRes, attemptRes] = await Promise.all([
    admin
      .from("services")
      .select("id, name, default_duration_minutes, price_cents, active, staff_booking, sort_order")
      .eq("studio_id", studio.id),
    admin.from("practitioners").select("id, display_name").eq("studio_id", studio.id).eq("active", true),
    studio.practitioner_capacity_enabled === true
      ? admin.from("service_practitioners").select("service_id, practitioner_id").eq("studio_id", studio.id)
      : Promise.resolve({ data: null, error: null }),
    admin.rpc("appointment_has_blocking_dependents", { p_appointment_id: appointmentId, p_studio_id: studio.id }),
    isOwner
      ? createClient().then((db) =>
          db
            .from("appointment_settlements")
            .select("id")
            .eq("studio_id", studio.id)
            .eq("appointment_id", appointmentId)
            .is("superseded_at", null)
            .in("method", ["paid_cash", "paid_e_transfer", "paid_other_external", "waived"])
            .limit(1),
        )
      : Promise.resolve({ data: null, error: null }),
    admin
      .from("payment_charge_attempts")
      .select("charge_reason")
      .eq("studio_id", studio.id)
      .eq("appointment_id", appointmentId)
      .not("status", "in", "(cancelled,failed)")
      .limit(1),
  ]);
  if (svcRes.error || prRes.error || linkRes.error || blockRes.error || settledRes.error || attemptRes.error) {
    console.error(JSON.stringify({ event: "edit_appointment_context_read_failed" }));
    return { ok: false, error: "Could not load this appointment. Please try again." };
  }

  const links = (linkRes.data ?? null) as Array<{ service_id: string; practitioner_id: string }> | null;
  const services: EditServiceOption[] = ((svcRes.data ?? []) as Array<{
    id: string;
    name: string;
    default_duration_minutes: number;
    price_cents: number | null;
    active: boolean;
    staff_booking: string | null;
    sort_order: number | null;
  }>)
    .filter((s) => s.active || s.staff_booking === "enabled" || s.id === appt.service_id)
    .sort((a, b) => (a.sort_order ?? 100) - (b.sort_order ?? 100) || a.name.localeCompare(b.name))
    .map((s) => ({
      id: s.id,
      name: s.name,
      staffOnly: s.staff_booking === "enabled",
      defaultDurationMinutes: s.default_duration_minutes,
      priceCents: withPrices ? s.price_cents : null,
      practitionerIds: links ? links.filter((l) => l.service_id === s.id).map((l) => l.practitioner_id) : null,
    }));

  const practitioners = ((prRes.data ?? []) as Array<{ id: string; display_name: string }>)
    .filter((p) => isOwner || p.id === practitioner.id)
    .map((p) => ({ id: p.id, displayName: p.display_name }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));

  let customPricing: AuthoritativeCustomPricingInput[] | null = null;
  if (withPrices) {
    const { data: pricing, error: pricingError } = await admin
      .from("client_pricing")
      .select("service_name, price_cents, notes, effective_from")
      .eq("studio_id", studio.id)
      .eq("client_id", appt.client_id);
    if (!pricingError) customPricing = (pricing ?? []) as AuthoritativeCustomPricingInput[];
  }

  const blocking = typeof blockRes.data === "string" ? blockRes.data : null;
  const attempt = ((attemptRes.data ?? []) as Array<{ charge_reason: string }>)[0];
  const attemptKey = attempt ? (attempt.charge_reason === "session_payment" ? "payment_state" : "manual_fee") : null;
  const lockKey = blocking ?? ((settledRes.data ?? []).length > 0 ? "settled" : attemptKey);
  const clientRow = (Array.isArray(appt.client) ? appt.client[0] : appt.client) as { name: string | null; preferred_name?: string | null } | null;

  return {
    ok: true,
    context: {
      appointment: {
        id: appt.id,
        startsAt: appt.starts_at,
        endsAt: appt.ends_at,
        durationMinutes: appt.duration_minutes,
        serviceId: appt.service_id,
        practitionerId: appt.practitioner_id,
        notes: appt.notes,
        notesFingerprint: notesFingerprint(appt.notes),
        clientName: clientRow ? clientDisplayName(clientRow) || null : null,
      },
      timezone: studio.timezone,
      timeFormat: resolveTimeFormat(studio),
      today: todayInTz(studio.timezone),
      isOwner,
      practitionerRequired: studio.practitioner_capacity_enabled === true,
      services,
      practitioners,
      customPricing,
      shapeLockedReason: lockKey ? editRefusal(`protected_${lockKey}`).error : null,
    },
  };
}

export type LoadEditSlotsResult = { ok: true; slots: { start: string; label: string }[] } | { ok: false; error: string };

export async function loadEditSlotsAction(input: {
  appointmentId: string;
  localDate: string;
  durationMinutes: number;
  practitionerId: string | null;
}): Promise<LoadEditSlotsResult> {
  const appointmentId = typeof input?.appointmentId === "string" ? input.appointmentId : "";
  const localDate = typeof input?.localDate === "string" ? input.localDate : "";
  const practitionerId = typeof input?.practitionerId === "string" && input.practitionerId !== "" ? input.practitionerId : null;
  const duration = Number(input?.durationMinutes);
  if (!UUID_RE.test(appointmentId) || !isRealLocalDate(localDate) || (practitionerId !== null && !UUID_RE.test(practitionerId))) {
    return { ok: false, error: "Invalid request." };
  }
  if (!Number.isInteger(duration) || duration < 5 || duration > 480) return { ok: false, error: "Invalid request." };

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner" && practitionerId !== practitioner.id) {
    return { ok: false, error: "You can edit only your own appointments." };
  }
  if (practitionerId === null && studio.practitioner_capacity_enabled === true) return { ok: false, error: "Choose a practitioner." };
  const { createAdminClient } = await import("@/lib/supabase/admin-server");
  const admin = createAdminClient();
  const { data: appt, error: apptError } = await admin
    .from("appointments")
    .select("id, practitioner_id")
    .eq("id", appointmentId)
    .eq("studio_id", studio.id)
    .maybeSingle();
  if (apptError) return { ok: false, error: "Could not load available times. Please try again." };
  if (!appt) return { ok: false, error: "Appointment not found." };
  if (practitioner.role !== "owner" && appt.practitioner_id !== practitioner.id) {
    return { ok: false, error: "You can edit only your own appointments." };
  }
  try {
    const slots = await editOpenSlots(admin, studio, { appointmentId, localDate, durationMinutes: duration, practitionerId });
    return { ok: true, slots: slots.map((s) => ({ start: s.start, label: s.startLabel })) };
  } catch (err) {
    if (!(err instanceof Error) || !err.message.startsWith("availability_read_failed:")) throw err;
    console.error("edit_slots_availability_read_failed");
    return { ok: false, error: "Could not load available times." };
  }
}

export type EditAppointmentInput = {
  appointmentId: string;
  expected: {
    startsAt: string;
    endsAt: string;
    serviceId: string | null;
    practitionerId: string | null;
    notesFingerprint: string;
  };
  localDate: string;
  localTime: string;
  occurrence?: string | null;
  serviceId: string | null;
  durationMinutes: number;
  practitionerId: string | null;
  notesChanged: boolean;
  notes: string | null;
  outsideAvailabilityConfirmed: boolean;
  sameDayAck?: string | null;
};

export type EditAppointmentResult =
  | {
      ok: true;
      changed: EditField[];
      startsAt: string;
      endsAt: string;
      notificationStatus: MoveNotificationStatus | "not_sent";
      message: string;
      reminderNotice: string | null;
    }
  | { ok: false; code: EditRefusalCode; error: string }
  | { ok: false; code: "same_day"; error: string; sameDay: SameDayWarning };

const SAVE_FAILED = "We couldn't save these changes. Please try again.";

export async function editAppointmentAction(input: EditAppointmentInput): Promise<EditAppointmentResult> {
  const appointmentId = typeof input?.appointmentId === "string" ? input.appointmentId : "";
  const e = input?.expected;
  const serviceId = typeof input?.serviceId === "string" && input.serviceId !== "" ? input.serviceId : null;
  const practitionerId = typeof input?.practitionerId === "string" ? input.practitionerId : null;
  const duration = Number(input?.durationMinutes);
  const notes = typeof input?.notes === "string" ? input.notes : null;
  const notesChanged = input?.notesChanged === true;
  const override = input?.outsideAvailabilityConfirmed === true;
  if (
    !UUID_RE.test(appointmentId) ||
    !e ||
    !isInstant(e.startsAt) ||
    !isInstant(e.endsAt) ||
    (e.serviceId !== null && !UUID_RE.test(String(e.serviceId))) ||
    (e.practitionerId !== null && !UUID_RE.test(String(e.practitionerId))) ||
    typeof e.notesFingerprint !== "string" ||
    !/^[0-9a-f]{32}$/.test(e.notesFingerprint) ||
    (serviceId === null ? e.serviceId !== null : !UUID_RE.test(serviceId)) ||
    (practitionerId !== null && !UUID_RE.test(practitionerId)) ||
    !Number.isInteger(duration) ||
    typeof input.localDate !== "string" ||
    !isRealLocalDate(input.localDate) ||
    typeof input.localTime !== "string" ||
    !TIME_RE.test(input.localTime)
  ) {
    return { ok: false, code: "invalid", error: "Invalid request." };
  }
  if (notes !== null && notes.trim().length > EDIT_NOTES_MAX) {
    return { ok: false, ...editRefusal("notes_too_long") };
  }

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (override && practitioner.role !== "owner") {
    return { ok: false, ...editRefusal("not_authorized") };
  }
  const { createAdminClient } = await import("@/lib/supabase/admin-server");
  const admin = createAdminClient();

  const { data: appt, error: apptError } = await admin
    .from("appointments")
    .select("id, client_id, status, starts_at, duration_minutes, practitioner_id, client:clients!appointments_client_same_studio_fk(archived_at)")
    .eq("id", appointmentId)
    .eq("studio_id", studio.id)
    .maybeSingle();
  if (apptError) return { ok: false, code: "invalid", error: SAVE_FAILED };
  if (!appt) return { ok: false, ...editRefusal("appointment_not_found") };
  if (practitioner.role !== "owner" && appt.practitioner_id !== practitioner.id) return { ok: false, ...editRefusal("not_authorized") };
  if (appt.status !== "confirmed" || Date.parse(appt.starts_at) <= Date.now()) return { ok: false, ...editRefusal("appointment_not_editable") };
  if (Date.parse(appt.starts_at) !== Date.parse(e.startsAt) || (appt.practitioner_id ?? null) !== e.practitionerId) {
    return { ok: false, ...editRefusal("stale_appointment") };
  }

  let observeClient: Promise<Awaited<ReturnType<typeof createClient>>> | undefined;
  const observeDb = () => (observeClient ??= createClient());
  observePermission(observeDb, studio.id, practitioner.role, { key: "appt.move", appointmentId });
  if (practitionerId && practitionerId !== appt.practitioner_id) {
    observePermission(observeDb, studio.id, practitioner.role, { key: "appt.reassign" });
  }

  const choice = editStart({
    originalStartsAt: e.startsAt,
    localDate: input.localDate,
    localTime: input.localTime,
    timezone: studio.timezone,
    timeFormat: resolveTimeFormat(studio),
    occurrence: typeof input.occurrence === "string" ? input.occurrence : null,
  });
  if (choice && !choice.ok) return { ok: false, code: "invalid", error: choice.error };
  if (!choice || choice.instant.getTime() <= Date.now()) return { ok: false, ...editRefusal("invalid_time") };
  const newStart = choice.instant;

  let appOrigin: string;
  try {
    appOrigin = getRequiredAppOrigin();
  } catch {
    return { ok: false, code: "invalid", error: SAVE_FAILED };
  }

  const capacityOn = studio.practitioner_capacity_enabled === true;
  const startChanged = newStart.getTime() !== Date.parse(appt.starts_at);
  if ((startChanged || duration > appt.duration_minutes) && isArchivedClient(appt.client)) return { ok: false, code: "invalid", error: ARCHIVED_CLIENT_BOOKING_MESSAGE };
  const placementChanged = startChanged || (capacityOn && practitionerId !== null && practitionerId !== appt.practitioner_id);
  if (placementChanged || (!capacityOn && duration !== appt.duration_minutes)) {
    let verdict: Awaited<ReturnType<typeof studioWideEditVerdict>> | "not_offered" = "ok";
    try {
      if (!capacityOn) {
        verdict = await studioWideEditVerdict(admin, {
          studioId: studio.id,
          timezone: studio.timezone,
          start: newStart,
          end: new Date(newStart.getTime() + duration * 60_000),
          allowOutsideAvailability: override,
        });
      }
      // Constraint: booking and moving take only an offered time unless the owner overrides, so an edit does too.
      if (verdict === "ok" && placementChanged && !override) {
        const open = await editOpenSlots(admin, studio, {
          appointmentId,
          localDate: input.localDate,
          durationMinutes: duration,
          practitionerId: practitionerId ?? appt.practitioner_id,
        });
        if (!startIsOffered(open, newStart)) verdict = "not_offered";
      }
    } catch (err) {
      if (!(err instanceof Error) || !err.message.startsWith("availability_read_failed:")) throw err;
      console.error(JSON.stringify({ event: "edit_appointment_availability_read_failed" }));
      return { ok: false, code: "invalid", error: SAVE_FAILED };
    }
    if (verdict !== "ok") return { ok: false, ...editRefusal(verdict) };
  }

  if (appt.client_id && editSameDayCheckNeeded(appt.starts_at, newStart.toISOString(), studio.timezone)) {
    const rls = await observeDb().catch(() => null);
    const sameDay = rls
      ? await checkSameDay(rls, {
          studioId: studio.id,
          clientId: appt.client_id,
          timezone: studio.timezone,
          timeFormat: resolveTimeFormat(studio),
          proposedStart: newStart,
          durationMinutes: duration,
          excludeAppointmentId: appointmentId,
          ack: typeof input.sameDayAck === "string" ? input.sameDayAck : null,
        })
      : { kind: "proceed" as const };
    if (sameDay.kind === "warn") {
      return { ok: false, code: "same_day", error: SAME_DAY_FALLBACK_ERROR, sameDay: sameDay.warning };
    }
  }

  const ownerMayOverride = practitioner.role === "owner" && !override;
  const { data: rows, error } = await admin.rpc("edit_appointment", {
    p_appointment_id: appointmentId,
    p_studio_id: studio.id,
    p_actor_practitioner_id: practitioner.id,
    p_expected_starts_at: e.startsAt,
    p_expected_ends_at: e.endsAt,
    p_expected_service_id: e.serviceId,
    p_expected_practitioner_id: e.practitionerId,
    p_expected_notes_md5: e.notesFingerprint,
    p_new_starts_at: newStart.toISOString(),
    p_new_service_id: serviceId,
    p_new_duration_minutes: duration,
    p_new_practitioner_id: practitionerId,
    p_set_notes: notesChanged,
    p_new_notes: notes,
    p_allow_outside_availability: override,
  });
  if (error) {
    const code = (error as { code?: string }).code;
    if (code === "HB001" && ownerMayOverride) return { ok: false, ...editRefusal("buffer_gap") };
    if (code === "HB001") return { ok: false, ...editRefusal("buffer_conflict") };
    if (code === "23P01") return { ok: false, ...editRefusal("conflict") };
    console.error(JSON.stringify({ event: "edit_appointment_rpc_error", code: dbErrorCode(error) }));
    // Constraint: no database code, or a connection one (08), means the edit may have been saved.
    return !code || code.startsWith("08") ? { ok: false, ...EDIT_UNCONFIRMED } : { ok: false, code: "invalid", error: SAVE_FAILED };
  }
  const row = (Array.isArray(rows) ? rows[0] : rows) as
    | { result: string; new_starts_at: string; new_ends_at: string; changed: string[] | null }
    | undefined;
  if (!row) return { ok: false, ...EDIT_UNCONFIRMED };
  if (row.result === "buffer_conflict" && ownerMayOverride) return { ok: false, ...editRefusal("buffer_gap") };
  if (row.result === "practitioner_closed" && ownerMayOverride) {
    let blockedOut = true;
    try {
      blockedOut = await studioDayBlockedOut(admin, studio.id, localDateString(newStart, studio.timezone));
    } catch (err) {
      if (!(err instanceof Error) || !err.message.startsWith("availability_read_failed:")) throw err;
      console.error(JSON.stringify({ event: "edit_appointment_availability_read_failed" }));
    }
    if (!blockedOut) return { ok: false, ...editRefusal("practitioner_off_day") };
  }
  if (row.result !== "edited") return { ok: false, ...editRefusal(row.result) };

  const changed = (row.changed ?? []) as EditField[];
  const plan = editNotificationPlan(changed, studio.appointment_edit_notice_enabled === true);
  const notificationStatus: MoveNotificationStatus | "not_sent" = plan.kind
    ? await notifyAppointmentMoved(admin, {
        appointmentId,
        studioId: studio.id,
        appOrigin,
        resultKind: plan.kind,
        otherChanges: plan.otherChanges,
        lengthChanged: changed.includes("duration"),
      })
    : "not_sent";
  const reminderNotice =
    changed.includes("time") && appt.client_id
      ? await moveReminderNotice(admin, { studioId: studio.id, appointmentId, clientId: appt.client_id, newStartsAt: row.new_starts_at })
      : null;

  revalidatePath("/calendar");
  revalidatePath("/calendar/upcoming");
  revalidatePath(`/calendar/${appointmentId}`);
  revalidatePath(`/clients/${appt.client_id}`);
  revalidatePath("/dashboard");

  return {
    ok: true,
    changed,
    startsAt: row.new_starts_at,
    endsAt: row.new_ends_at,
    notificationStatus,
    message:
      notificationStatus === "degraded"
        ? "Appointment updated, but the client notification could not be delivered."
        : notificationStatus === "sent"
          ? "Appointment updated. The client has been told."
          : "Appointment updated.",
    reminderNotice,
  };
}
