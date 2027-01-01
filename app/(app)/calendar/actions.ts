"use server";

import { loadAftercareOverrides, resolveVisitAftercare } from "@/lib/postcare/visit-aftercare";
import { verifySavedBookingCard } from "@/lib/booking/verify-saved-card";
import { BILLING_LOCK_STAFF_MESSAGE, billingLockOwnerMessage, isBillingLockError } from "@/lib/subscriptions/lock-message";
import { clientFacingPractitionerName } from "@/lib/email/client-facing-practitioner-name";
import { loadTreatmentTimeNameFields } from "@/lib/treatment-time/client-first-name";
import { recordAppointmentCancelNotifications } from "@/lib/notifications/appointment-cancel-notification";
import { scheduleAppointmentChangeSms } from "@/lib/sms/appointment-change-jobs";
import { CLIENT_NAME_MAX, CLIENT_NAME_TOO_LONG } from "@/lib/clients/identity";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { observePermission } from "@/lib/permissions/observe-permission";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { getAvailableSlots, INTERNAL_SLOT_PACKING } from "@/lib/booking/slots";
import { captureServerEvent } from "@/lib/analytics/server";
import { generateCancellationToken } from "@/lib/booking/tokens";
import {
  generateAppointmentToken,
  hashAppointmentToken,
} from "@/lib/booking/appointment-token";
import { ensureIntakeForClient } from "@/lib/intake/queries";
import {
  buildTreatmentTimeLine,
  getTreatmentTimeContextForEmail,
} from "@/lib/treatment-time/queries";
import {
  logEmailFailure,
  recordEmailAttempt,
  sendBookingConfirmationToClient,
  sendBookingNotificationToPractitioner,
  sendCancellationEmail,
  sendPostcareToClient,
  type EmailSendFailure,
} from "@/lib/email/send-appointment";
import { sendBookingConfirmationSmsToClient } from "@/lib/sms/send-appointment";
import { confirmationRecoveryProof } from "@/lib/sms/confirmation-recovery";
import { clientNotice } from "@/lib/email/client-notice";
import { clientEmailProblem, type ClientEmailProblem } from "@/lib/email/client-email-problem";
import { confirmationSmsWillPass } from "@/lib/sms/consent-gate";
import { checkAppointmentSmsPermission } from "@/lib/sms/consent-ledger-store";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import { normalizePhoneForSms } from "@/lib/sms/phone";
import { localDateString, resolveTimeFormat } from "@/lib/booking/tz";
import { appointmentStartFromLocal } from "@/lib/booking/local-time-policy";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { safeLog } from "@/lib/logging/safe-log";
import { dbErrorCode, failureCode } from "@/lib/logging/error-class";
import { checkSameDay, sameDayAckFrom, SAME_DAY_FALLBACK_ERROR, type SameDayWarning } from "@/lib/booking/same-day";

export type BookResult =
  | { ok: true; appointmentId: string; clientEmail?: ClientEmailProblem }
  | { ok: false; error: string; code?: "slot_taken" }
  | { ok: false; error: string; code: "same_day"; sameDay: SameDayWarning };

type BookingRpcRow = {
  result: string;
  appointment_id: string | null;
  starts_at: string | null;
  ends_at: string | null;
};

function bookingResultMessage(result: string | undefined): string {
  switch (result) {
    case "booking_paused":
      return "New bookings are paused for this studio right now.";
    case "not_authorized":
      return "You can only book appointments for yourself.";
    case "invalid_practitioner":
      return "That practitioner isn't available for new bookings.";
    case "not_eligible":
      return "That practitioner isn't set up to perform this service.";
    case "invalid_client":
      return "Client not found.";
    case "invalid_service":
      return "Service not found.";
    case "invalid_time":
      return "That time is in the past. Please choose a future time.";
    case "invalid_duration":
      return "That appointment length isn't valid.";
    case "practitioner_closed":
      return "That practitioner isn't working at that time.";
    case "outside_availability":
      return "That time is outside the practitioner's availability.";
    case "buffer_conflict":
      return "That time is within the buffer around another appointment. Turn on “Outside your regular availability” to book it anyway.";
    case "studio_not_found":
    case "invalid_studio":
      return "Could not create the appointment. Please try again.";
    default:
      return "Could not create the appointment. Please try again.";
  }
}

function logBookingDbError(
  action: string,
  stage: string,
  code: string | undefined,
): void {
  console.error(`booking_action_db_error:${action}:${stage}:${code ?? "unknown"}`);
}

async function confirmationSmsPermitted(
  studioId: string,
  appointmentId: string,
  phone: string,
  c: { clientSmsOptOutSource?: string | null; clientSmsOptedOutAt?: string | null; clientSmsConsentAt?: string | null },
): Promise<boolean> {
  const admin = (await import("@/lib/supabase/admin-server")).createAdminClient();
  const sender = await resolveStudioSmsSender(admin, studioId);
  if (!sender.ok) return false;
  const permission = await checkAppointmentSmsPermission(admin, {
    studioId,
    appointmentId,
    phone,
    sender: sender.senderE164,
    smsType: "confirmation",
    rowStopAt: c.clientSmsOptOutSource === "twilio_stop" ? (c.clientSmsOptedOutAt ?? null) : null,
    rowConsentAt: c.clientSmsConsentAt ?? null,
  });
  return permission.ok;
}

export async function bookAppointmentForClientAction(
  formData: FormData,
): Promise<BookResult> {
  const clientId = formDataStr(formData, "client_id");
  const serviceId = formDataStr(formData, "service_id");
  const startsAt = formDataStr(formData, "starts_at");
  const typedDate = formDataStr(formData, "local_date");
  const typedTime = formDataStr(formData, "local_time");
  const isTyped = typedDate !== "" && typedTime !== "";
  const notes = formDataStrOrNull(formData, "notes");
  const allowOutsideAvailability =
    formDataStr(formData, "allow_outside_availability") === "true";

  const DURATION_OVERRIDE_MIN = 15;
  const DURATION_OVERRIDE_MAX = 360;
  const DURATION_OVERRIDE_STEP = 15;
  function parseDurationOverride(raw: string | null): number | null {
    if (!raw) return null;
    const n = parseInt(raw.trim(), 10);
    if (!Number.isFinite(n)) return null;
    if (n < DURATION_OVERRIDE_MIN || n > DURATION_OVERRIDE_MAX) return null;
    if (n % DURATION_OVERRIDE_STEP !== 0) return null;
    return n;
  }
  const rawDurationOverride = formDataStrOrNull(
    formData,
    "duration_minutes_override",
  );
  const durationOverride = parseDurationOverride(rawDurationOverride);
  if (rawDurationOverride && durationOverride == null) {
    return {
      ok: false,
      error: `Duration must be a ${DURATION_OVERRIDE_STEP}-minute multiple between ${DURATION_OVERRIDE_MIN} and ${DURATION_OVERRIDE_MAX}.`,
    };
  }
  if (durationOverride != null && !allowOutsideAvailability) {
    return {
      ok: false,
      error: "Custom duration requires the outside-availability override.",
    };
  }

  if (!clientId || !serviceId || (!isTyped && !startsAt)) {
    return { ok: false, error: "Missing fields." };
  }

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return { ok: false, error: "Inactive practitioners cannot book." };
  }
  if (allowOutsideAvailability && practitioner.role !== "owner") {
    return {
      ok: false,
      error: "Only the studio owner can book outside your normal availability.",
    };
  }

  const submittedPractitionerId = formDataStrOrNull(formData, "practitioner_id");
  const targetPractitionerId =
    practitioner.role === "owner" && submittedPractitionerId
      ? submittedPractitionerId
      : practitioner.id;

  const supabase = await createClient();

  observePermission(supabase, studio.id, practitioner.role, { key: "appt.book", practitionerId: targetPractitionerId });

  const { data: service, error: serviceErr } = await supabase
    .from("services")
    .select("*")
    .eq("id", serviceId)
    .eq("studio_id", studio.id)
    .eq("active", true)
    .maybeSingle();
  if (serviceErr) {
    logBookingDbError("book_appointment", "service_lookup", dbErrorCode(serviceErr));
    return { ok: false, error: "Could not load the service. Please try again." };
  }
  if (!service) return { ok: false, error: "Service not found." };

  const { data: client, error: clientErr } = await supabase
    .from("clients")
    .select("id, name, email, phone, sms_consent_at, sms_opted_out_at, sms_opt_out_source")
    .eq("id", clientId)
    .eq("studio_id", studio.id)
    .maybeSingle();
  if (clientErr) {
    logBookingDbError("book_appointment", "client_lookup", dbErrorCode(clientErr));
    return { ok: false, error: "Could not load the client. Please try again." };
  }
  if (!client) return { ok: false, error: "Client not found." };

  const choice = isTyped
    ? appointmentStartFromLocal(typedDate, typedTime, studio.timezone, resolveTimeFormat(studio), formDataStr(formData, "local_occurrence"))
    : { ok: true as const, instant: new Date(startsAt) };
  if (choice && !choice.ok) return { ok: false, error: choice.error };
  const start = choice?.instant;
  if (!start || Number.isNaN(start.getTime())) {
    return { ok: false, error: "Invalid start time." };
  }
  if (start.getTime() <= Date.now()) {
    return { ok: false, error: "That time is in the past. Please choose a future time." };
  }
  const effectiveDurationMinutes =
    durationOverride ?? service.default_duration_minutes;
  const end = new Date(start.getTime() + effectiveDurationMinutes * 60_000);

  if (!allowOutsideAvailability) {
    const dateStr = localDateString(start, studio.timezone);
    try {
      const slots = await getAvailableSlots(
        supabase,
        {
          id: studio.id,
          timezone: studio.timezone,
          default_appointment_duration_minutes:
            studio.default_appointment_duration_minutes,
          buffer_minutes: studio.buffer_minutes,
          practitioner_capacity_enabled: studio.practitioner_capacity_enabled,
        },
        dateStr,
        service.default_duration_minutes,
        undefined,
        targetPractitionerId,
        INTERNAL_SLOT_PACKING,
      );
      const isFree = slots.some(
        (s) => new Date(s.start).getTime() === start.getTime(),
      );
      if (!isFree) {
        return {
          ok: false,
          error:
            "That time is no longer available. Please choose another time.",
        };
      }
    } catch (err) {
      if (!(err instanceof Error) || !err.message.startsWith("availability_read_failed:")) throw err;
      console.error("booking_action_availability_read_failed");
      return { ok: false, error: "Could not create the appointment. Please try again." };
    }
  }

  if (studio.booking_all_card_mode != null && !await verifySavedBookingCard(studio.id, clientId, studio.booking_all_card_mode)) {
    return { ok: false, error: "Could not verify an authorized card. Ask the client to check their card in the portal before booking." };
  }

  const sameDay = await checkSameDay(supabase, {
    studioId: studio.id,
    clientId,
    timezone: studio.timezone,
    timeFormat: resolveTimeFormat(studio),
    proposedStart: start,
    durationMinutes: effectiveDurationMinutes,
    ack: sameDayAckFrom(formData),
  });
  if (sameDay.kind === "warn") {
    return { ok: false, code: "same_day", error: SAME_DAY_FALLBACK_ERROR, sameDay: sameDay.warning };
  }

  const appointmentToken = generateAppointmentToken();
  const admin = createAdminClient();
  const { data: rpcRows, error: rpcErr } = await admin.rpc(
    "create_internal_appointment_v2",
    {
      p_studio_id: studio.id,
      p_actor_practitioner_id: practitioner.id,
      p_target_practitioner_id: targetPractitionerId,
      p_client_id: clientId,
      p_service_id: serviceId,
      p_starts_at: start.toISOString(),
      p_cancellation_token_hash: hashAppointmentToken(appointmentToken),
      p_notes: notes,
      p_duration_override_minutes: durationOverride,
      p_allow_outside_availability: allowOutsideAvailability,
    },
  );
  if (rpcErr) {
    if (rpcErr.code === "HB071") return { ok: false, error: "Ask the client to save and authorize a valid card in their portal before booking. No appointment was created." };
    if (rpcErr.code === "23P01") {
      console.error(
        JSON.stringify({
          event: "booking_slot_collision",
          studioId: studio.id,
          startsAt: start.toISOString(),
          endsAt: end.toISOString(),
          source: "in_app_calendar",
          timestamp: new Date().toISOString(),
        }),
      );
      return {
        ok: false,
        error: "This time overlaps another appointment or a block. Choose a different time.",
        code: "slot_taken",
      };
    }
    if (isBillingLockError(rpcErr)) {
      logBookingDbError("book_appointment", "billing_lock", dbErrorCode(rpcErr));
      return { ok: false, error: practitioner.role === "owner" ? billingLockOwnerMessage(rpcErr) : BILLING_LOCK_STAFF_MESSAGE };
    }
    logBookingDbError("book_appointment", "rpc", dbErrorCode(rpcErr));
    return { ok: false, error: "Could not create the appointment. Please try again." };
  }
  const outcome = (rpcRows as BookingRpcRow[] | null)?.[0];
  if (!outcome || outcome.result !== "created" || !outcome.appointment_id) {
    return { ok: false, error: bookingResultMessage(outcome?.result) };
  }
  const createdId = outcome.appointment_id;
  const { data: created } = await supabase
    .from("appointments")
    .select("*")
    .eq("id", createdId)
    .maybeSingle();
  if (!created) {
    revalidatePath("/calendar");
    revalidatePath("/dashboard");
    return { ok: true, appointmentId: createdId };
  }

  const assignedNotificationContact = async () => {
    if (!created.practitioner_id) throw new Error("assigned_practitioner_unavailable");
    const { data: assigned, error: assignedError } = await supabase
      .from("practitioners")
      .select("display_name, email")
      .eq("id", created.practitioner_id)
      .eq("studio_id", studio.id)
      .eq("active", true)
      .maybeSingle();
    if (assignedError || !assigned?.email?.trim()) {
      throw new Error("assigned_practitioner_unavailable");
    }
    return {
      practitionerName: assigned.display_name?.trim() || assigned.email,
      clientPractitionerName: clientFacingPractitionerName(assigned) ?? studio.name,
      practitionerEmail: assigned.email,
    };
  };

  const report: EmailReport = { clientEmail: null };
  try {
    await dispatchBookingEmails({
      appointment: created,
      service,
      studio,
      ...(await assignedNotificationContact()),
      clientName: client.name,
      clientEmail: client.email,
      clientPhone: client.phone,
      clientSmsConsentAt: client.sms_consent_at,
      clientSmsOptedOutAt: client.sms_opted_out_at,
      clientSmsOptOutSource: client.sms_opt_out_source ?? null,
      notes,
    }, report);
  } catch (e) {
    console.error(
      `booking_action_post_commit_error:dispatch:${e instanceof Error ? e.name : "unknown"}`,
    );
  }

  revalidatePath("/calendar");
  revalidatePath("/calendar/upcoming");
  revalidatePath(`/clients/${clientId}`);
  revalidatePath("/dashboard");

  captureServerEvent("appointment_booked");

  return { ok: true, appointmentId: created.id, ...(report.clientEmail ? { clientEmail: report.clientEmail } : {}) };
}

const LOGGABLE_ERROR_NAMES = new Set([
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "AbortError",
  "TimeoutError",
]);
function boundedErrorName(err: unknown): string {
  if (!(err instanceof Error)) return "non_error";
  return LOGGABLE_ERROR_NAMES.has(err.name) ? err.name : "other";
}

export async function cancelAppointmentAction(formData: FormData): Promise<{
  ok: true;
  clientEmail?: ClientEmailProblem;
} | { ok: false; error: string }> {
  const appointmentId = formDataStr(formData, "appointment_id");
  const reason = formDataStrOrNull(formData, "reason");
  if (!appointmentId) return { ok: false, error: "Missing appointment id." };

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();

  const { createAdminClient } = await import("@/lib/supabase/admin-server");
  const admin = createAdminClient();
  const { data: rpcResult, error: rpcErr } = await admin.rpc(
    "practitioner_cancel_appointment",
    {
      p_appointment_id: appointmentId,
      p_studio_id: studio.id,
      p_practitioner_id: practitioner.id,
      p_reason: reason,
    },
  );
  if (rpcErr) {
    console.error(
      JSON.stringify({
        event: "practitioner_cancel_rpc_error",
        code: dbErrorCode(rpcErr),
        appointmentId,
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Could not cancel this appointment." };
  }
  if (rpcResult === "already_cancelled") {
    return { ok: true };
  }
  if (rpcResult === "not_authorized") {
    return { ok: false, error: "You are not authorized to cancel this appointment." };
  }
  if (rpcResult !== "cancelled") {
    return {
      ok: false,
      error: "This appointment cannot be cancelled from its current state.",
    };
  }

  scheduleAppointmentChangeSms(admin, studio.id, appointmentId);
  await recordAppointmentCancelNotifications(admin, {
    appointmentId,
    studioId: studio.id,
    reasonLabel: null,
    actorPractitionerId: practitioner.id,
  });

  let clientEmail: ClientEmailProblem | null = null;
  const reportUnsentEmail = (problem: ClientEmailProblem, failure: EmailSendFailure = "unknown") => {
    clientEmail = problem;
    if (problem === "closed" || problem === "no_address") return;
    logEmailFailure({ appointmentId, emailType: "cancellation", error: failure, retryable: false, attemptNumber: 1, studioId: studio.id });
  };
  const supabase = await createClient();
  const { data: appt } = await supabase
    .from("appointments")
    .select("client_id, starts_at, duration_minutes, service_id")
    .eq("id", appointmentId)
    .eq("studio_id", studio.id)
    .maybeSingle();
  if (appt) {
    const { data: client, error: clientError } = await supabase
      .from("clients")
      .select("name, email")
      .eq("id", appt.client_id)
      .maybeSingle();
    if (clientError || !client) reportUnsentEmail("not_sent");
    else if (!client.email) reportUnsentEmail("no_address");
    const { data: service } = appt.service_id
      ? await supabase
          .from("services")
          .select("name")
          .eq("id", appt.service_id)
          .maybeSingle()
      : { data: null };

    if (client?.email) {
      try {
        const sent = await sendCancellationEmail({
          nameReader: admin,
          clientNotice: clientNotice(admin, {
            studioId: studio.id, subjectId: appointmentId, clientId: appt.client_id,
            startsAt: appt.starts_at, purpose: "appointment_cancellation",
          }),
          appointmentId,
          to: client.email,
          recipientName: client.name,
          clientName: client.name,
          studio,
          serviceName: service?.name ?? "your appointment",
          durationMinutes: appt.duration_minutes,
          startsAt: new Date(appt.starts_at),
          actorName: clientFacingPractitionerName(practitioner),
          actorRole: practitioner.role === "owner" ? "owner" : "practitioner",
          reason,
          isClient: true,
          rebookUrl: `${getRequiredAppOrigin()}/book/${studio.slug}`,
        });
        const problem = clientEmailProblem(sent);
        if (problem) reportUnsentEmail(problem, sent.ok ? undefined : sent.error);
      } catch (err) {
        reportUnsentEmail("unconfirmed");
        safeLog.error(
          JSON.stringify({
            event: "client_cancel_notification_email_failed",
            error_name: boundedErrorName(err),
          }),
        );
      }
    }

    revalidatePath(`/clients/${appt.client_id}`);
  } else {
    reportUnsentEmail("not_sent");
  }
  revalidatePath("/calendar");
  revalidatePath("/calendar/upcoming");
  revalidatePath(`/calendar/${appointmentId}`);
  return { ok: true, ...(clientEmail ? { clientEmail } : {}) };
}

export type AppointmentStateActionResult =
  | { ok: true }
  | { ok: false; code?: "provider_sent_status_unrecorded"; error: string };

export async function markAppointmentCompleteAction(
  formData: FormData,
): Promise<AppointmentStateActionResult> {
  const appointmentId = formDataStr(formData, "appointment_id");
  if (!appointmentId) return { ok: false, error: "Missing appointment id." };

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return { ok: false, error: "Inactive practitioners cannot mark appointments complete." };
  }

  const { createAdminClient } = await import("@/lib/supabase/admin-server");
  const admin = createAdminClient();
  const { error: rpcErr } = await admin.rpc("mark_appointment_complete", {
    p_appointment_id: appointmentId,
    p_studio_id: studio.id,
    p_practitioner_id: practitioner.id,
  });
  if (rpcErr) {
    console.error(
      JSON.stringify({
        event: "mark_complete_rpc_error",
        code: dbErrorCode(rpcErr),
        appointmentId,
        timestamp: new Date().toISOString(),
      }),
    );
    if (rpcErr.message?.includes("has not started yet")) {
      return { ok: false, error: "This appointment hasn't started yet." };
    }
    if (rpcErr.message?.includes("not yet ended")) {
      return { ok: false, error: "This appointment hasn't ended yet." };
    }
    if (rpcErr.message?.includes("not confirmed")) {
      return {
        ok: false,
        error: "Only confirmed appointments can be marked complete.",
      };
    }
    return { ok: false, error: "Could not mark this appointment complete." };
  }

  const { autoSendPostcareOnComplete } = await import("./postcare-auto-send");
  await autoSendPostcareOnComplete(appointmentId, studio.id, practitioner.id);

  revalidatePath("/calendar");
  revalidatePath("/calendar/upcoming");
  revalidatePath(`/calendar/${appointmentId}`);
  return { ok: true };
}

export async function markAppointmentNoShowAction(
  formData: FormData,
): Promise<AppointmentStateActionResult> {
  const appointmentId = formDataStr(formData, "appointment_id");
  if (!appointmentId) return { ok: false, error: "Missing appointment id." };

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return { ok: false, error: "Inactive practitioners cannot mark no-shows." };
  }

  const { createAdminClient } = await import("@/lib/supabase/admin-server");
  const admin = createAdminClient();
  const { data: rpcResult, error: rpcErr } = await admin.rpc(
    "mark_appointment_no_show",
    {
      p_appointment_id: appointmentId,
      p_studio_id: studio.id,
      p_practitioner_id: practitioner.id,
    },
  );
  if (rpcErr) {
    console.error(
      JSON.stringify({
        event: "mark_no_show_rpc_error",
        code: dbErrorCode(rpcErr),
        appointmentId,
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Could not mark this appointment as no-show." };
  }
  if (rpcResult === "too_early") {
    return {
      ok: false,
      error: "You can only mark a no-show after the appointment end time.",
    };
  }
  if (rpcResult === "not_authorized") {
    return { ok: false, error: "You are not authorized to mark this appointment." };
  }
  if (rpcResult !== "marked") {
    return {
      ok: false,
      error: "Only confirmed appointments can be marked as no-show.",
    };
  }

  revalidatePath("/calendar");
  revalidatePath("/calendar/upcoming");
  revalidatePath(`/calendar/${appointmentId}`);
  return { ok: true };
}

function formDataStr(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === "string" ? v.trim() : "";
}

function formDataStrOrNull(fd: FormData, key: string): string | null {
  const v = formDataStr(fd, key);
  return v.length === 0 ? null : v;
}

export type CreateClientFromCalendarResult =
  | {
      ok: true;
      client: {
        id: string;
        name: string;
        email: string | null;
        phone: string | null;
        pronouns: string | null;
      };
    }
  | { ok: false; error: string };

export async function createClientForCalendarBookingAction(
  formData: FormData,
): Promise<CreateClientFromCalendarResult> {
  const name = formDataStr(formData, "name");
  if (!name) return { ok: false, error: "Name is required." };
  if (name.length > CLIENT_NAME_MAX) return { ok: false, error: CLIENT_NAME_TOO_LONG };
  const email = formDataStrOrNull(formData, "email");
  const phone = formDataStrOrNull(formData, "phone");
  const pronouns = formDataStrOrNull(formData, "pronouns");

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return { ok: false, error: "Inactive practitioners cannot add clients." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("clients")
    .insert({
      studio_id: studio.id,
      name,
      email,
      phone,
      pronouns,
      created_by: practitioner.id,
    })
    .select("id, name, email, phone, pronouns")
    .single();

  if (error || !data) {
    logBookingDbError("create_client", "insert", dbErrorCode(error));
    return { ok: false, error: "Could not create the client. Please try again." };
  }

  revalidatePath("/clients");
  revalidatePath("/dashboard");
  revalidatePath("/calendar");

  return {
    ok: true,
    client: {
      id: data.id,
      name: data.name,
      email: data.email,
      phone: data.phone,
      pronouns: data.pronouns,
    },
  };
}

export type LastServiceResult =
  | {
      ok: true;
      lastService: {
        serviceId: string;
        serviceName: string;
        durationMinutes: number;
        lastLocalDate: string;
      } | null;
    }
  | { ok: false; error: string };

export async function fetchLastServiceForClientAction(
  clientId: string,
): Promise<LastServiceResult> {
  const id = (clientId ?? "").trim();
  if (!id) return { ok: false, error: "Missing client id." };

  const { studio } = await getCurrentPractitionerWithStudio();
  const supabase = await createClient();

  type Row = {
    service_id: string | null;
    starts_at: string;
    duration_minutes: number;
    service:
      | { name: string | null }
      | { name: string | null }[]
      | null;
  };

  async function mostRecentWithStatus(status: string): Promise<Row | null> {
    const { data, error } = await supabase
      .from("appointments")
      .select("service_id, starts_at, duration_minutes, service:services(name)")
      .eq("studio_id", studio.id)
      .eq("client_id", id)
      .eq("status", status)
      .not("service_id", "is", null)
      .order("starts_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) {
      logBookingDbError("last_service", "query", dbErrorCode(error));
      throw new Error("last_service_query_failed");
    }
    return (data as Row | null) ?? null;
  }

  try {
    const row =
      (await mostRecentWithStatus("completed")) ??
      (await mostRecentWithStatus("confirmed"));
    if (!row || !row.service_id) return { ok: true, lastService: null };

    const svc = Array.isArray(row.service) ? row.service[0] : row.service;
    const serviceName = svc?.name?.trim() || "Service";
    return {
      ok: true,
      lastService: {
        serviceId: row.service_id,
        serviceName,
        durationMinutes: row.duration_minutes,
        lastLocalDate: localDateString(new Date(row.starts_at), studio.timezone),
      },
    };
  } catch {
    return { ok: false, error: "Could not load the last service. Please try again." };
  }
}

type DispatchParams = {
  appointment: import("@/lib/types/database").Appointment;
  service: import("@/lib/types/database").Service;
  studio: import("@/lib/types/database").Studio;
  practitionerName: string;
  clientPractitionerName: string;
  practitionerEmail: string;
  clientName: string;
  clientEmail: string | null;
  clientPhone: string | null;
  clientSmsConsentAt?: string | null;
  clientSmsOptedOutAt?: string | null;
  clientSmsOptOutSource?: string | null;
  notes: string | null;
};

type EmailReport = { clientEmail: ClientEmailProblem | null };

async function dispatchBookingEmails(p: DispatchParams, report: EmailReport) {
  const appOrigin = getRequiredAppOrigin();
  const token = generateCancellationToken(
    p.appointment.id,
    new Date(p.appointment.starts_at),
  );
  const cancellationUrl = `${appOrigin}/cancel/${token}`;
  const rescheduleUrl = `${appOrigin}/reschedule/${token}`;
  const manageUrl = `${appOrigin}/manage/${token}`;
  const appointmentUrl = `${appOrigin}/calendar`;

  const emailWanted = Boolean(p.clientEmail && p.studio.send_confirmation_emails);
  const smsRowGate = confirmationSmsWillPass(p.studio, {
    phone: p.clientPhone,
    sms_consent_at: p.clientSmsConsentAt ?? null,
    sms_opted_out_at: p.clientSmsOptedOutAt ?? null,
    sms_opt_out_source: p.clientSmsOptOutSource ?? null,
  });
  const smsPhone = normalizePhoneForSms(p.clientPhone ?? null);
  const smsCanCarry = smsRowGate && smsPhone !== null && (await confirmationSmsPermitted(p.studio.id, p.appointment.id, smsPhone, p));
  const intake =
    emailWanted || smsCanCarry
      ? await ensureIntakeForClient({
          studioId: p.studio.id,
          clientId: p.appointment.client_id,
          appOrigin,
          emailed: emailWanted,
        })
      : null;
  const { createAdminClient } = await import("@/lib/supabase/admin-server");
  const admin = createAdminClient();
  const confirmationNotice = clientNotice(admin, {
    studioId: p.studio.id, subjectId: p.appointment.id, clientId: p.appointment.client_id,
    startsAt: p.appointment.starts_at, purpose: "appointment_confirmation",
  });
  if (emailWanted && p.clientEmail) {
    const treatmentTimeLine = p.studio.show_treatment_time_to_clients
      ? buildTreatmentTimeLine({
          enabled: true,
          client: await loadTreatmentTimeNameFields(createAdminClient(), p.studio.id, p.appointment.client_id, p.clientName),
          context: await getTreatmentTimeContextForEmail(
            p.studio.id,
            p.appointment.client_id,
          ),
        })
      : null;
    const result = await sendBookingConfirmationToClient({
      nameReader: admin,
      clientNotice: confirmationNotice,
      appointment: p.appointment,
      service: p.service,
      studio: p.studio,
      practitionerDisplayName: p.clientPractitionerName,
      clientName: p.clientName,
      clientEmail: p.clientEmail,
      cancellationUrl,
      rescheduleUrl,
      intakeUrl: intake?.url ?? null,
      treatmentTimeLine,
      appBaseUrl: appOrigin,
    });
    report.clientEmail = clientEmailProblem(result);
    await recordEmailAttempt(admin, p.appointment.id, "confirmation", result.ok);
    if (!result.ok) {
      logEmailFailure({
        appointmentId: p.appointment.id,
        emailType: "confirmation",
        error: result.error,
        retryable: result.retryable,
        attemptNumber: 1,
      });
    }
  }

  const smsResult = await sendBookingConfirmationSmsToClient({
    admin,
    appointmentId: p.appointment.id,
    startsAt: new Date(p.appointment.starts_at),
    timezone: p.studio.timezone,
    studio: p.studio,
    client: {
      phone: p.clientPhone,
      sms_consent_at: p.clientSmsConsentAt ?? null,
      sms_opted_out_at: p.clientSmsOptedOutAt ?? null,
      sms_opt_out_source: p.clientSmsOptOutSource ?? null,
    },
    intakeUrl: intake?.url ?? null,
    manageUrl,
  });
  if (!p.clientEmail && p.studio.send_confirmation_emails && !smsResult?.ok) report.clientEmail = "no_address";
  await confirmationNotice.recover(
    () => confirmationRecoveryProof(smsResult, p.clientPhone),
    (result) => { report.clientEmail = clientEmailProblem(result); },
  );

  if (p.studio.notify_practitioner_on_new_booking === false) {
    return;
  }
  await sendBookingNotificationToPractitioner({
      nameReader: createAdminClient(),
    appointment: p.appointment,
    service: p.service,
    studio: p.studio,
    practitionerName: p.practitionerName,
    practitionerEmail: p.practitionerEmail,
    clientName: p.clientName,
    clientEmail: p.clientEmail ?? "",
    clientPhone: p.clientPhone,
    notes: p.notes,
    appointmentUrl,
    referralSourceLabel: null,
  });
}


function postcareClaimRefusalCopy(result: string): string {
  switch (result) {
    case "not_completed":
      return "Postcare can be sent once the appointment is completed.";
    case "already_sent":
      return "Postcare has already been sent. Open the page again to use Resend.";
    case "never_sent":
      return "Postcare has not been sent yet, so there is nothing to resend.";
    case "already_claimed":
      return "Postcare is being sent in another window. Refresh in a moment.";
    case "not_authorized":
      return "You do not have access to send postcare for this appointment.";
    default:
      return "Could not send postcare. Please try again.";
  }
}

function logPostcare(event: string, fields: Record<string, unknown>): void {
  console.error(JSON.stringify({ event, ...fields, timestamp: new Date().toISOString() }));
}

export async function sendPostcareEmailAction(
  formData: FormData,
): Promise<AppointmentStateActionResult> {
  const appointmentId = formDataStr(formData, "appointment_id");
  const isResend = formDataStr(formData, "is_resend") === "true";
  const treatmentPerformedDuringConsultation =
    formDataStr(formData, "treatment_performed_during_consultation") === "true";
  if (!appointmentId) return { ok: false, error: "Missing appointment id." };

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return { ok: false, error: "Inactive practitioners cannot send postcare." };
  }

  const { createAdminClient } = await import("@/lib/supabase/admin-server");
  const admin = createAdminClient();
  const { data: appt, error: lookupErr } = await admin
    .from("appointments")
    .select(
      "id, studio_id, status, starts_at, postcare_email_sent_at, postcare_email_send_attempts, postcare_email_claimed_at, postcare_email_failed_at, client:clients(id, name, email), service:services(id, name, modality), studio:studios(id, name, owner_email, timezone, postcare_aftercare_text, postcare_warning_signs_text, postcare_product_recommendations_text, postcare_review_url, postcare_review_prompt_text, postcare_contact_email), practitioner:practitioners!appointments_practitioner_same_studio_fk(id, display_name)",
    )
    .eq("id", appointmentId)
    .eq("studio_id", studio.id)
    .maybeSingle();
  if (lookupErr) {
    console.error(
      JSON.stringify({
        event: "send_postcare_lookup_failed",
        code: dbErrorCode(lookupErr),
        appointmentId,
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Could not send postcare. Please try again." };
  }
  if (!appt) return { ok: false, error: "Appointment not found." };

  const client = pickPostcareRel(appt.client);
  const service = pickPostcareRel(appt.service);
  const studioRow = pickPostcareRel(appt.studio);
  const performer = pickPostcareRel(appt.practitioner);

  if (!client?.email) {
    return {
      ok: false,
      error: "This client has no email on file. Add one to send postcare.",
    };
  }
  if (
    service?.modality === "consultation" &&
    !treatmentPerformedDuringConsultation
  ) {
    return {
      ok: false,
      error:
        "Postcare for consultations can only be sent when treatment was performed.",
    };
  }
  if (!studioRow) {
    return { ok: false, error: "Could not send postcare. Please try again." };
  }
  const overrides = await loadAftercareOverrides(admin, appointmentId, studio.id);
  if (!overrides.ok) {
    return { ok: false, error: "Could not send postcare. Please try again." };
  }
  const aftercareText = resolveVisitAftercare(
    { aftercareText: studioRow.postcare_aftercare_text, deliveryMode: null },
    overrides.overrides,
  ).aftercareText;
  if (!aftercareText || aftercareText.trim().length === 0) {
    return {
      ok: false,
      error:
        "Add postcare aftercare text in Studio settings before sending postcare.",
    };
  }


  const { data: claimRows, error: claimRpcErr } = await admin.rpc(
    "claim_postcare_send",
    {
      p_appointment_id: appointmentId,
      p_studio_id: studio.id,
      p_actor_practitioner_id: practitioner.id,
      p_is_resend: isResend,
    },
  );
  if (claimRpcErr) {
    logPostcare("send_postcare_claim_command_failed", {
      code: dbErrorCode(claimRpcErr),
      appointmentId,
    });
    return { ok: false, error: "Could not send postcare. Please try again." };
  }
  const claim = (Array.isArray(claimRows) ? claimRows[0] : claimRows) as
    | { result: string; claimed_at: string | null }
    | null
    | undefined;
  if (!claim) {
    logPostcare("send_postcare_claim_empty", { appointmentId });
    return { ok: false, error: "Could not send postcare. Please try again." };
  }
  if (claim.result !== "claimed" || !claim.claimed_at) {
    return { ok: false, error: postcareClaimRefusalCopy(claim.result) };
  }
  const claimToken = claim.claimed_at;

  const current = await loadAftercareOverrides(admin, appointmentId, studio.id);
  const currentText = current.ok
    ? resolveVisitAftercare(
        { aftercareText: studioRow.postcare_aftercare_text, deliveryMode: null },
        current.overrides,
      ).aftercareText
    : null;
  if (!currentText || currentText.trim().length === 0) {
    await admin.rpc("release_postcare_claim", {
      p_appointment_id: appointmentId,
      p_studio_id: studio.id,
      p_claimed_at: claimToken,
    });
    return { ok: false, error: "Could not send postcare. Please try again." };
  }

  const startsAt = appt.starts_at ? new Date(appt.starts_at) : null;
  const result = await sendPostcareToClient({
    appointmentId,
    clientName: client.name ?? "",
    clientEmail: client.email,
    studio: studioRow as unknown as import("@/lib/types/database").Studio,
    practitionerName: clientFacingPractitionerName(performer),
    serviceName: service?.name ?? null,
    startsAt,
    aftercareText: currentText,
    warningSignsText: studioRow.postcare_warning_signs_text ?? null,
    productRecommendationsText:
      studioRow.postcare_product_recommendations_text ?? null,
    reviewUrl: studioRow.postcare_review_url ?? null,
    reviewPromptText: studioRow.postcare_review_prompt_text ?? null,
  });
  if (!result.ok) {
    console.error(
      JSON.stringify({
        event: "send_postcare_email_failed",
        appointmentId,
        retryable: result.retryable,
        timestamp: new Date().toISOString(),
      }),
    );
    const { data: settleRows, error: settleErr } = await admin.rpc(
      "settle_postcare_send",
      {
        p_appointment_id: appointmentId,
        p_studio_id: studio.id,
        p_claimed_at: claimToken,
        p_success: false,
        p_retryable: result.retryable,
      },
    );
    const settled = (Array.isArray(settleRows) ? settleRows[0] : settleRows) as
      | { result: string }
      | null
      | undefined;
    if (settleErr || settled?.result !== "settled") {
      logPostcare("send_postcare_settle_failure_unpersisted", {
        code: failureCode(settleErr, settled?.result),
        appointmentId,
      });
    }
    revalidatePath(`/calendar/${appointmentId}`);
    return {
      ok: false,
      error:
        "Postcare email could not be sent. You can try resending it from the appointment page.",
    };
  }

  const { data: okRows, error: successSettleErr } = await admin.rpc(
    "settle_postcare_send",
    {
      p_appointment_id: appointmentId,
      p_studio_id: studio.id,
      p_claimed_at: claimToken,
      p_success: true,
      p_retryable: false,
    },
  );
  const okSettled = (Array.isArray(okRows) ? okRows[0] : okRows) as
    | { result: string }
    | null
    | undefined;
  const successWriteErr =
    successSettleErr ?? (okSettled?.result === "settled" ? null : { code: okSettled?.result });
  if (successWriteErr) {
    console.error(
      JSON.stringify({
        event: "send_postcare_success_write_failed",
        code: dbErrorCode(successWriteErr),
        appointmentId,
        timestamp: new Date().toISOString(),
      }),
    );
  }

  revalidatePath(`/calendar/${appointmentId}`);
  if (successWriteErr) {
    return {
      ok: false,
      code: "provider_sent_status_unrecorded",
      error:
        "The email provider accepted the message, but Hone could not record the send status. Refresh before trying again.",
    };
  }
  return { ok: true };
}

function pickPostcareRel<T>(v: T | T[] | null | undefined): T | null {
  if (v == null) return null;
  return Array.isArray(v) ? (v[0] ?? null) : v;
}

const VISIT_AFTERCARE_REFUSALS: Record<string, string> = {
  already_sent: "Aftercare was already sent for this visit, so it can't be changed.",
  in_flight: "Aftercare is sending right now. Try again in a few minutes.",
  too_long: "Keep this visit's aftercare under 5,000 characters.",
  invalid: "Choose either your own text or skip, not both.",
  not_authorized: "You can't change aftercare for this visit.",
  not_found: "You can't change aftercare for this visit.",
};

export async function setVisitAftercareAction(input: {
  appointmentId: string;
  text: string | null;
  skip: boolean;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) return { ok: false, error: VISIT_AFTERCARE_REFUSALS.not_authorized };
  if (typeof input?.appointmentId !== "string" || !input.appointmentId) {
    return { ok: false, error: VISIT_AFTERCARE_REFUSALS.not_found };
  }
  const text = typeof input.text === "string" && input.text.trim().length > 0 ? input.text : null;
  const { data, error } = await createAdminClient().rpc("set_postcare_visit_override", {
    p_appointment_id: input.appointmentId,
    p_studio_id: studio.id,
    p_actor_practitioner_id: practitioner.id,
    p_text: text,
    p_skip: input.skip === true,
  });
  if (error) {
    logPostcare("set_visit_aftercare_failed", { code: dbErrorCode(error), appointmentId: input.appointmentId });
    return { ok: false, error: "Could not save. Please try again." };
  }
  if (data !== "saved") {
    return { ok: false, error: VISIT_AFTERCARE_REFUSALS[String(data)] ?? "Could not save. Please try again." };
  }
  revalidatePath(`/calendar/${input.appointmentId}`);
  return { ok: true };
}
