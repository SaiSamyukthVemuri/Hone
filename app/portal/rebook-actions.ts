"use server";

import { clientFacingPractitionerName } from "@/lib/email/client-facing-practitioner-name";
import { loadTreatmentTimeNameFields } from "@/lib/treatment-time/client-first-name";
import { notificationClientName } from "@/lib/notifications/client-name";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { requirePortalSessionForAction } from "@/lib/portal/session";
import {
  getPortalBookableServices,
  getPortalBookingReadiness,
  pickPortalBookableService,
  type PortalBookableService,
} from "@/lib/portal/queries";
import { sendBookingConfirmationSmsToClient } from "@/lib/sms/send-appointment";
import { deliverConfirmation } from "@/lib/messages/channel-mode";
import { getAvailableSlots, type Slot } from "@/lib/booking/slots";
import { loadPublicSlotsByDate } from "@/lib/booking/public-slot-range";
import {
  horizonRangeInStudioTz,
  isWithinPublicBookingHorizon,
  maxPublicBookingHorizonDays,
} from "@/lib/booking/horizon";
import { addDays, localTimeString12h, localDateString, todayInTz } from "@/lib/booking/tz";
import {
  generateAppointmentToken,
  hashAppointmentToken,
} from "@/lib/booking/appointment-token";
import type { ConfirmationEmailStatus } from "@/lib/booking/confirmation-presentation";
import { clientSelfServicePolicyFromStudio } from "@/lib/booking/client-self-service-policy";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { ensureIntakeForClient, stampIntakeLinkEmailed } from "@/lib/intake/queries";
import {
  logEmailFailure,
  recordEmailAttempt,
  sendBookingConfirmationToClient,
  sendBookingNotificationToPractitioner,
} from "@/lib/email/send-appointment";
import { recordPractitionerNotification } from "@/lib/notifications/practitioner-notifications";
import { buildBookedText } from "@/lib/notifications/notification-text";
import {
  buildTreatmentTimeLine,
  getTreatmentTimeContextForEmail,
} from "@/lib/treatment-time/queries";
import {
  PORTAL_REBOOK_GENERIC_REFUSAL,
  PORTAL_REBOOK_OUTSIDE_WINDOW,
  PORTAL_REBOOK_SERVICE_UNAVAILABLE,
  PORTAL_REBOOK_SESSION_EXPIRED,
  PORTAL_REBOOK_SLOT_TAKEN,
  PORTAL_REBOOK_STUDIO_UNAVAILABLE,
  type PortalRebookRefusalCode,
} from "@/lib/portal/rebook-copy";
import type { Studio } from "@/lib/types/database";
import { dbErrorCode, failureCode } from "@/lib/logging/error-class";

type Refusal = { ok: false; error: string; code: PortalRebookRefusalCode };

const refuse = (code: PortalRebookRefusalCode, error: string): Refusal => ({
  ok: false,
  error,
  code,
});

export type PortalRebookSlotsResult =
  | { ok: true; slots: Slot[] }
  | Refusal;

export type PortalRebookNextAvailableResult =
  | { ok: true; date: string | null }
  | Refusal;

export type PortalRebookResult =
  | {
      ok: true;
      appointmentId: string;
      manageUrl: string;
      startsAt: string;
      serviceName: string;
      confirmationEmail: string | null;
      confirmationEmailStatus: ConfirmationEmailStatus;
      selfService: { cancellation: boolean; reschedule: boolean };
    }
  | Refusal;

function logRebookError(event: string, detail: Record<string, unknown>) {
  console.error(
    JSON.stringify({ event, ...detail, timestamp: new Date().toISOString() }),
  );
}

type PortalBookingContext = {
  studio: Studio;
  clientId: string;
  clientName: string;
  clientPreferredName: string | null;
  clientEmail: string | null;
  clientPhone: string | null;
  clientSmsConsentAt: string | null;
  clientSmsOptedOutAt: string | null;
};

async function resolvePortalBookingContext(): Promise<
  { ok: true; ctx: PortalBookingContext } | Refusal
> {
  const access = await requirePortalSessionForAction(PORTAL_REBOOK_SESSION_EXPIRED);
  if (!access.ok) return refuse(access.code, access.error);
  const session = access.session;

  const studioId = session.studioId;
  const clientId = session.clientId;

  const admin = createAdminClient();

  const { data: clientRowRaw, error: clientErr } = await readWithPreferredName((includePreferred) =>
    admin
      .from("clients")
      .select(`${preferredNameColumn(includePreferred)}id, name, email, phone, sms_consent_at, sms_opted_out_at, archived_at`)
      .eq("id", clientId)
      .eq("studio_id", studioId)
      .maybeSingle(),
  );
  const clientRow = clientRowRaw as {
    id: string;
    name: string | null;
    preferred_name?: string | null;
    email: string | null;
    phone: string | null;
    sms_consent_at: string | null;
    sms_opted_out_at: string | null;
    archived_at: string | null;
  } | null;
  if (clientErr) {
    logRebookError("portal_rebook_client_lookup_failed", {
      code: dbErrorCode(clientErr),
      studioId,
    });
    return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);
  }
  if (!clientRow || clientRow.archived_at != null) {
    return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);
  }

  const { data: studioRow, error: studioErr } = await admin
    .from("studios")
    .select("*")
    .eq("id", studioId)
    .maybeSingle();
  if (studioErr || !studioRow) {
    logRebookError("portal_rebook_studio_lookup_failed", {
      code: studioErr ? dbErrorCode(studioErr) : null,
      studioId,
    });
    return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);
  }

  const bookable = await getPortalBookingReadiness(studioId);
  if (bookable === null) {
    logRebookError("portal_rebook_readiness_read_failed", { studioId });
    return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);
  }
  if (!bookable) {
    return refuse("studio_unavailable", PORTAL_REBOOK_STUDIO_UNAVAILABLE);
  }

  return {
    ok: true,
    ctx: {
      studio: studioRow as Studio,
      clientId,
      clientName: ((clientRow.name as string | null) ?? "").trim() || "Client",
      clientPreferredName: clientRow.preferred_name ?? null,
      clientEmail: (clientRow.email as string | null) ?? null,
      clientPhone: (clientRow.phone as string | null) ?? null,
      clientSmsConsentAt: (clientRow.sms_consent_at as string | null) ?? null,
      clientSmsOptedOutAt: (clientRow.sms_opted_out_at as string | null) ?? null,
    },
  };
}

async function resolvePortalService(
  studioId: string,
  clientId: string,
  serviceId: string,
): Promise<{ ok: true; service: PortalBookableService } | Refusal> {
  const services = await getPortalBookableServices(studioId, clientId);
  if (services == null) {
    logRebookError("portal_rebook_service_read_failed", { studioId });
    return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);
  }
  const service = pickPortalBookableService(services, serviceId);
  if (!service) {
    return refuse("service_unavailable", PORTAL_REBOOK_SERVICE_UNAVAILABLE);
  }
  return { ok: true, service };
}

function publicStudioShape(studio: Studio) {
  return {
    id: studio.id,
    timezone: studio.timezone,
    default_appointment_duration_minutes:
      studio.default_appointment_duration_minutes,
    buffer_minutes: studio.buffer_minutes,
  };
}

export async function loadPortalRebookSlotsAction(params: {
  serviceId: string;
  date: string;
}): Promise<PortalRebookSlotsResult> {
  const resolved = await resolvePortalBookingContext();
  if (!resolved.ok) return resolved;
  const { studio, clientId } = resolved.ctx;

  const horizon = horizonRangeInStudioTz(
    studio.timezone,
    studio.public_booking_horizon_months,
  );
  if (params.date < horizon.minDateStr || params.date > horizon.maxDateStr) {
    return refuse("outside_window", PORTAL_REBOOK_OUTSIDE_WINDOW);
  }

  const service = await resolvePortalService(studio.id, clientId, params.serviceId);
  if (!service.ok) return service;

  const admin = createAdminClient();
  const range = await loadPublicSlotsByDate(admin, {
    studioId: studio.id,
    timezone: studio.timezone,
    publicBookingHorizonMonths: studio.public_booking_horizon_months,
    bufferMinutes: studio.buffer_minutes,
    serviceDurationMinutes: service.service.default_duration_minutes,
  }, [params.date]);
  if (!range.ok) {
    logRebookError("portal_rebook_slot_read_failed", { studioId: studio.id });
    return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);
  }
  return { ok: true, slots: range.byDate[0]?.slots ?? [] };
}

export async function loadPortalRebookNextAvailableAction(params: {
  serviceId: string;
  fromDate: string;
}): Promise<PortalRebookNextAvailableResult> {
  const resolved = await resolvePortalBookingContext();
  if (!resolved.ok) return resolved;
  const { studio, clientId } = resolved.ctx;

  const service = await resolvePortalService(studio.id, clientId, params.serviceId);
  if (!service.ok) return service;

  const admin = createAdminClient();
  const today = todayInTz(studio.timezone);
  const horizon = horizonRangeInStudioTz(
    studio.timezone,
    studio.public_booking_horizon_months,
  );
  const startDate = params.fromDate < today ? today : params.fromDate;
  if (startDate > horizon.maxDateStr) return { ok: true, date: null };

  const SCAN_CAP = maxPublicBookingHorizonDays() + 14;
  const dates: string[] = [];
  let cursor = startDate;
  while (cursor <= horizon.maxDateStr && dates.length < SCAN_CAP) {
    dates.push(cursor);
    cursor = addDays(cursor, 1);
  }

  const range = await loadPublicSlotsByDate(
    admin,
    {
      studioId: studio.id,
      timezone: studio.timezone,
      publicBookingHorizonMonths: studio.public_booking_horizon_months,
      bufferMinutes: studio.buffer_minutes,
      serviceDurationMinutes: service.service.default_duration_minutes,
    },
    dates,
    new Date(),
    { stopAfterFirstMatch: true },
  );

  if (!range.ok) {
    logRebookError("portal_rebook_next_available_read_failed", {
      studioId: studio.id,
    });
    return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);
  }

  return { ok: true, date: range.byDate[0]?.date ?? null };
}

export async function bookAnotherAppointmentAction(
  formData: FormData,
): Promise<PortalRebookResult> {
  const resolved = await resolvePortalBookingContext();
  if (!resolved.ok) return resolved;
  const {
    studio,
    clientId,
    clientName,
    clientPreferredName,
    clientEmail,
    clientPhone,
    clientSmsConsentAt,
    clientSmsOptedOutAt,
  } = resolved.ctx;

  const serviceId = trimmed(formData.get("serviceId"));
  const startsAtRaw = trimmed(formData.get("startsAt"));
  const notes = nullable(formData.get("notes"));
  if (!serviceId || !startsAtRaw) {
    return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);
  }

  const start = new Date(startsAtRaw);
  if (Number.isNaN(start.getTime())) {
    return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);
  }
  if (
    !isWithinPublicBookingHorizon(
      start,
      studio.timezone,
      studio.public_booking_horizon_months,
    )
  ) {
    return refuse("outside_window", PORTAL_REBOOK_OUTSIDE_WINDOW);
  }
  if (start.getTime() <= Date.now()) {
    return refuse("slot_taken", PORTAL_REBOOK_SLOT_TAKEN);
  }

  const service = await resolvePortalService(studio.id, clientId, serviceId);
  if (!service.ok) return service;

  const admin = createAdminClient();

  try {
    const slots = await getAvailableSlots(
      admin,
      publicStudioShape(studio),
      localDateString(start, studio.timezone),
      service.service.default_duration_minutes,
    );
    const offered = slots.some(
      (s) => new Date(s.start).getTime() === start.getTime(),
    );
    if (!offered) return refuse("slot_taken", PORTAL_REBOOK_SLOT_TAKEN);
  } catch (err) {
    if (!(err instanceof Error) || !err.message.startsWith("availability_read_failed:")) throw err;
    logRebookError("portal_rebook_advisory_read_failed", { studioId: studio.id });
  }

  let appOrigin: string;
  try {
    appOrigin = getRequiredAppOrigin();
  } catch (err) {
    logRebookError("portal_rebook_app_origin_unresolved", {
      studioId: studio.id,
      errorClass: err instanceof Error ? err.name : "unknown",
    });
    return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);
  }

  const appointmentToken = generateAppointmentToken();
  const { data: rpcRows, error: rpcErr } = await admin.rpc(
    "create_public_appointment",
    {
      p_studio_id: studio.id,
      p_client_id: clientId,
      p_service_id: serviceId,
      p_starts_at: start.toISOString(),
      p_cancellation_token_hash: hashAppointmentToken(appointmentToken),
      p_notes: notes,
      p_referral_source: null,
    },
  );

  const commandRow = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
  const commandResult = (commandRow?.result as string | undefined) ?? null;
  const createdId =
    commandResult === "created" && commandRow?.appointment_id
      ? (commandRow.appointment_id as string)
      : null;

  if (rpcErr || !createdId) {
    const collided = rpcErr?.code === "23P01" || rpcErr?.code === "HB001";
    const SLOT_CODES = new Set([
      "time_unavailable",
      "outside_availability",
      "studio_closed",
      "invalid_time",
      "not_a_public_slot",
    ]);
    if (collided || (commandResult != null && SLOT_CODES.has(commandResult))) {
      logRebookError("portal_rebook_slot_rejected", {
        studioId: studio.id,
        code: failureCode(rpcErr, commandResult),
      });
      return refuse("slot_taken", PORTAL_REBOOK_SLOT_TAKEN);
    }
    if (commandResult === "outside_horizon") {
      return refuse("outside_window", PORTAL_REBOOK_OUTSIDE_WINDOW);
    }
    if (commandResult === "invalid_service") {
      return refuse("service_unavailable", PORTAL_REBOOK_SERVICE_UNAVAILABLE);
    }
    logRebookError("portal_rebook_commit_refused", {
      studioId: studio.id,
      code: failureCode(rpcErr, commandResult, "no_result"),
    });
    return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);
  }

  const postCommit = async <T,>(
    event: string,
    fallback: T,
    fn: () => Promise<T> | T,
  ): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      logRebookError(event, {
        appointmentId: createdId,
        studioId: studio.id,
        errorClass: err instanceof Error ? err.name : "unknown",
      });
      return fallback;
    }
  };

  const created = {
    id: createdId,
    starts_at: commandRow?.starts_at as string,
    ends_at: commandRow?.ends_at as string,
    duration_minutes: commandRow?.duration_minutes as number,
    created_at: (commandRow?.created_at as string | undefined) ?? null,
  } as unknown as import("@/lib/types/database").Appointment;

  const assignedPractitionerId =
    (commandRow?.practitioner_id as string | null | undefined) ?? null;
  type AssignedPractitioner = {
    id: string;
    display_name: string | null;
    email: string | null;
  };
  const assignedPractitioner = assignedPractitionerId
    ? await postCommit<AssignedPractitioner | null>(
        "portal_rebook_practitioner_lookup_threw",
        null,
        async () => {
          const { data: pr, error: prErr } = await admin
            .from("practitioners")
            .select("id, display_name, email")
            .eq("id", assignedPractitionerId)
            .eq("studio_id", studio.id)
            .maybeSingle();
          if (prErr || !pr) {
            logRebookError("portal_rebook_practitioner_lookup_failed", {
              code: prErr ? dbErrorCode(prErr) : null,
              studioId: studio.id,
            });
            return null;
          }
          return pr as AssignedPractitioner;
        },
      )
    : null;
  const practitionerDisplayName =
    clientFacingPractitionerName(assignedPractitioner) ?? studio.name;

  const notificationName = notificationClientName({ name: clientName, preferred_name: clientPreferredName });
  await postCommit("portal_rebook_practitioner_notification_threw", undefined, () => {
    const bookedText = buildBookedText({
      clientName: notificationName,
      serviceName: service.service.name,
      dayLabel: formatDayLabel(start, studio.timezone),
      timeLabel: localTimeString12h(start, studio.timezone),
    });
    return recordPractitionerNotification({
      studioId: studio.id,
      practitionerId: assignedPractitionerId,
      eventType: "new_booking",
      title: bookedText.title,
      body: bookedText.body,
      appointmentId: createdId,
      clientId,
      href: `/calendar/${createdId}`,
    });
  });

  const cancellationUrl = `${appOrigin}/cancel/${appointmentToken}`;
  const rescheduleUrl = `${appOrigin}/reschedule/${appointmentToken}`;
  const manageUrl = `${appOrigin}/manage/${appointmentToken}`;

  const fallback = studio.confirmation_email_fallback === true;
  const intake = await postCommit<{ id: string; url: string } | null>(
    "portal_rebook_intake_threw",
    null,
    () => ensureIntakeForClient({ studioId: studio.id, clientId, appOrigin, emailed: !fallback }),
  );

  let confirmationEmailStatus = "disabled" as ConfirmationEmailStatus;
  const sendEmail = async () => {
    if (studio.send_confirmation_emails && !clientEmail) {
      confirmationEmailStatus = "failed";
      logRebookError("portal_rebook_no_client_email_on_file", {
        appointmentId: createdId,
        studioId: studio.id,
      });
    } else if (studio.send_confirmation_emails && clientEmail) {
      const treatmentTimeLine = studio.show_treatment_time_to_clients
        ? await postCommit<string | null>(
            "portal_rebook_treatment_time_threw",
            null,
            async () =>
              buildTreatmentTimeLine({
                enabled: true,
                client: await loadTreatmentTimeNameFields(admin, studio.id, clientId, clientName),
                context: await getTreatmentTimeContextForEmail(studio.id, clientId),
              }),
          )
        : null;
      const result = await postCommit<{
        ok: boolean;
        error?: string;
        retryable?: boolean;
      }>(
        "portal_rebook_confirmation_email_threw",
        { ok: false, error: "confirmation sender threw", retryable: false },
        () =>
          sendBookingConfirmationToClient({
        nameReader: admin,
            appointment: created,
            service: service.service,
            studio,
            practitionerDisplayName,
            clientName,
            clientEmail,
            cancellationUrl,
            rescheduleUrl,
            intakeUrl: intake?.url ?? null,
            treatmentTimeLine,
            appBaseUrl: appOrigin,
          }),
      );
      confirmationEmailStatus = result.ok ? "sent" : "failed";
      await postCommit("portal_rebook_email_attempt_write_threw", undefined, () =>
        recordEmailAttempt(admin, createdId, "confirmation", result.ok),
      );
      if (result.ok && fallback && intake) {
        await postCommit("portal_rebook_intake_emailed_stamp_threw", undefined, () => stampIntakeLinkEmailed(admin, intake.id));
      }
      if (!result.ok) {
        await postCommit("portal_rebook_email_failure_log_threw", undefined, () =>
          logEmailFailure({
            appointmentId: createdId,
            emailType: "confirmation",
            error: result.error ?? "unknown",
            retryable: result.retryable ?? false,
            attemptNumber: 1,
          }),
        );
      }
    }

  };

  const sendSms = () => postCommit("portal_rebook_confirmation_sms_threw", undefined, () =>
    sendBookingConfirmationSmsToClient({
      admin,
      appointmentId: createdId,
      startsAt: start,
      timezone: studio.timezone,
      studio,
      client: {
        phone: clientPhone,
        sms_consent_at: clientSmsConsentAt,
        sms_opted_out_at: clientSmsOptedOutAt,
      },
      intakeUrl: intake?.url ?? null,
      manageUrl,
    }),
  );
  await deliverConfirmation({ fallback, sendEmail, sendSms });

  if (
    assignedPractitioner?.email &&
    studio.notify_practitioner_on_new_booking !== false
  ) {
    await postCommit("portal_rebook_practitioner_email_threw", undefined, () =>
      sendBookingNotificationToPractitioner({
      nameReader: admin,
        appointment: created,
        service: service.service,
        studio,
        practitionerName:
          assignedPractitioner.display_name?.trim() ||
          assignedPractitioner.email ||
          "Practitioner",
        practitionerEmail: assignedPractitioner.email as string,
        clientName,
        clientEmail: clientEmail ?? "",
        clientPhone,
        notes,
        appointmentUrl: `${appOrigin}/calendar/${createdId}`,
        referralSourceLabel: null,
      }),
    );
  }

  await postCommit("portal_rebook_revalidate_threw", undefined, () => {
    revalidatePath("/portal");
    revalidatePath("/calendar");
    revalidatePath("/calendar/upcoming");
  });

  const selfServicePolicy = clientSelfServicePolicyFromStudio(studio);
  return {
    ok: true,
    appointmentId: createdId,
    manageUrl,
    startsAt: start.toISOString(),
    serviceName: service.service.name,
    confirmationEmail: clientEmail,
    confirmationEmailStatus,
    selfService: {
      cancellation: selfServicePolicy.cancellation,
      reschedule: selfServicePolicy.reschedule,
    },
  };
}

function trimmed(value: FormDataEntryValue | null): string {
  return typeof value === "string" ? value.trim() : "";
}

function nullable(value: FormDataEntryValue | null): string | null {
  const t = trimmed(value);
  return t.length === 0 ? null : t;
}

function formatDayLabel(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(d);
}
