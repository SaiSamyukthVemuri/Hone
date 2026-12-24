"use server";

import { clientFacingPractitionerName } from "@/lib/email/client-facing-practitioner-name";
import { loadTreatmentTimeNameFields } from "@/lib/treatment-time/client-first-name";
import { notificationClientName } from "@/lib/notifications/client-name";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { loadPublicSlotsByDate } from "@/lib/booking/public-slot-range";
import {
  generateAppointmentToken,
  hashAppointmentToken,
} from "@/lib/booking/appointment-token";
import { verifyCancellationToken } from "@/lib/booking/tokens";
import { limitTokenRoute, RATE_LIMIT_MESSAGE } from "@/lib/rate-limit/public";
import {
  filterFutureSlots,
  getAvailableSlots,
  type ReservationExclusion,
  type Slot,
} from "@/lib/booking/slots";
import { addDays, localDateString, localTimeString12h, todayInTz } from "@/lib/booking/tz";
import { recordPractitionerNotification } from "@/lib/notifications/practitioner-notifications";
import { buildRescheduledText } from "@/lib/notifications/notification-text";
import {
  horizonRangeInStudioTz,
  maxPublicBookingHorizonDays,
} from "@/lib/booking/horizon";
import {
  logEmailFailure,
  recordEmailAttempt,
  sendBookingConfirmationToClient,
} from "@/lib/email/send-appointment";
import {
  buildPolicySnapshot,
  hasAnyPolicy,
} from "@/lib/booking/policy-acknowledgement";
import {
  FREE_CONSULT_WAITLIST_ONLY_CODE,
  FREE_CONSULT_WAITLIST_ONLY_ERROR,
  isFreeConsultWaitlistOnlyReschedule,
  type FreeConsultWaitlistOnlyCode,
} from "@/lib/booking/free-consult-reschedule-policy";
import {
  CLIENT_RESCHEDULE_DISABLED_CODE,
  clientRescheduleDisabledMessage,
  type ClientRescheduleDisabledCode,
} from "@/lib/booking/client-self-service-policy";
import { loadClientSelfServicePolicy } from "@/lib/booking/client-self-service-policy-store";
import { dbErrorCode, failureCode } from "@/lib/logging/error-class";
import { checkSameDay, sameDayAckFrom, SAME_DAY_FALLBACK_ERROR, type SameDayWarning } from "@/lib/booking/same-day";
import { getCurrentPortalSessionState } from "@/lib/portal/session";

const POLICY_ACK_REQUIRED_ERROR =
  "Please review and acknowledge the appointment policies before rescheduling.";

const POLICY_CHANGED_ERROR =
  "The studio's appointment policies changed while you were on this page. Please refresh, review them again, and confirm.";

const SAME_TIME_ERROR =
  "That's the time this appointment is already booked for. Pick a different time.";

const PAYMENT_STATE_ERROR =
  "This appointment can't be changed online. Please contact the studio and they'll help you reschedule.";

const PRACTITIONER_UNAVAILABLE_ERROR =
  "This appointment can't be changed online right now. Please contact the studio and they'll help you reschedule.";
import { sendBookingConfirmationSmsToClient } from "@/lib/sms/send-appointment";
import { deliverConfirmation } from "@/lib/messages/channel-mode";
import { ensureIntakeForClient, stampIntakeLinkEmailed } from "@/lib/intake/queries";
import {
  buildTreatmentTimeLine,
  getTreatmentTimeContextForEmail,
} from "@/lib/treatment-time/queries";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { portalLinkForAppointment } from "@/lib/portal/return-link";

type RescheduleClientRow = {
  name: string;
  preferred_name?: string | null;
  email: string | null;
  pending_email: string | null;
  first_visit_isolated_at: string | null;
  phone: string | null;
  sms_consent_at: string | null;
  sms_opted_out_at: string | null;
  sms_opt_out_source?: string | null;
};

const PUBLIC_RESCHEDULE_GENERIC_ERROR =
  "This reschedule link can't be used right now.";

async function resolveAppointmentIdFromToken(
  token: string,
): Promise<
  | { ok: true; appointment_id: string; rpc_token_hash: string }
  | { ok: false; error: "invalid" }
> {
  if (!token) return { ok: false, error: "invalid" };
  const admin = createAdminClient();
  const tokenHash = hashAppointmentToken(token);
  const { data } = await admin
    .from("appointments")
    .select("id")
    .eq("cancellation_token_hash", tokenHash)
    .maybeSingle();
  if (data) {
    return { ok: true, appointment_id: data.id, rpc_token_hash: tokenHash };
  }
  const v = verifyCancellationToken(token);
  if (v.ok) {
    const { data: row } = await admin
      .from("appointments")
      .select("cancellation_token_hash")
      .eq("id", v.appointment_id)
      .maybeSingle();
    if (row?.cancellation_token_hash) {
      return {
        ok: true,
        appointment_id: v.appointment_id,
        rpc_token_hash: row.cancellation_token_hash,
      };
    }
  }
  return { ok: false, error: "invalid" };
}

function logInternal(event: string, detail: Record<string, unknown>): void {
  try {
    console.error(
      JSON.stringify({
        event,
        ...detail,
        timestamp: new Date().toISOString(),
      }),
    );
  } catch {
    console.error(event, detail);
  }
}

type ReschedulableOriginal = {
  appointment_id: string;
  studio_id: string;
  client_id: string;
  rpc_token_hash: string;
  duration_minutes: number;
  practitioner_id: string | null;
  starts_at: string;
  portal_enabled: boolean;
  starts_at: string;
};

export type RescheduleRefusal = {
  ok: false;
  error: string;
  code?: FreeConsultWaitlistOnlyCode | ClientRescheduleDisabledCode;
};

type EmbeddedPolicyRow = {
  service:
    | { modality: string | null; name: string; price_cents: number | null }
    | Array<{ modality: string | null; name: string; price_cents: number | null }>
    | null;
  studio:
    | { id: string; slug: string | null }
    | Array<{ id: string; slug: string | null }>
    | null;
};

function firstEmbedded<T>(v: T | T[] | null | undefined): T | null {
  if (Array.isArray(v)) return v[0] ?? null;
  return v ?? null;
}

async function assertReschedulableOriginal(
  token: string,
): Promise<{ ok: true; original: ReschedulableOriginal } | RescheduleRefusal> {
  const resolved = await resolveAppointmentIdFromToken(token);
  if (!resolved.ok) {
    return { ok: false, error: PUBLIC_RESCHEDULE_GENERIC_ERROR };
  }
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("appointments")
    .select(
      "id, studio_id, client_id, practitioner_id, status, starts_at, duration_minutes, service:services(modality, name, price_cents), studio:studios(id, slug)",
    )
    .eq("id", resolved.appointment_id)
    .maybeSingle();
  if (error) {
    logInternal("public_reschedule_assert_lookup_failed", {
      code: dbErrorCode(error),
      appointmentId: resolved.appointment_id,
    });
    return { ok: false, error: PUBLIC_RESCHEDULE_GENERIC_ERROR };
  }
  if (!data) {
    return { ok: false, error: PUBLIC_RESCHEDULE_GENERIC_ERROR };
  }
  if (data.status !== "confirmed") {
    return { ok: false, error: PUBLIC_RESCHEDULE_GENERIC_ERROR };
  }
  if (new Date(data.starts_at).getTime() <= Date.now()) {
    return { ok: false, error: PUBLIC_RESCHEDULE_GENERIC_ERROR };
  }

  const selfService = await loadClientSelfServicePolicy(admin, data.studio_id);
  if (!selfService.ok) {
    return { ok: false, error: PUBLIC_RESCHEDULE_GENERIC_ERROR };
  }
  if (!selfService.policy.reschedule) {
    return {
      ok: false,
      error: clientRescheduleDisabledMessage(selfService.studioName),
      code: CLIENT_RESCHEDULE_DISABLED_CODE,
    };
  }

  const embedded = data as unknown as EmbeddedPolicyRow;
  if (
    isFreeConsultWaitlistOnlyReschedule({
      studioSlug: firstEmbedded(embedded.studio)?.slug ?? null,
      service: firstEmbedded(embedded.service),
    })
  ) {
    return {
      ok: false,
      error: FREE_CONSULT_WAITLIST_ONLY_ERROR,
      code: FREE_CONSULT_WAITLIST_ONLY_CODE,
    };
  }

  return {
    ok: true,
    original: {
      appointment_id: data.id,
      studio_id: data.studio_id,
      client_id: data.client_id,
      rpc_token_hash: resolved.rpc_token_hash,
      duration_minutes: data.duration_minutes,
      practitioner_id: data.practitioner_id ?? null,
      starts_at: data.starts_at,
      portal_enabled: selfService.policy.portal,
      starts_at: data.starts_at,
    },
  };
}

type RescheduleSlotContext = {
  studio: {
    id: string;
    timezone: string;
    default_appointment_duration_minutes: number;
    buffer_minutes: number;
    practitioner_capacity_enabled: boolean;
    practitioner_hours_enabled: boolean;
    public_booking_horizon_months: number;
  };
  durationMinutes: number;
  practitionerId: string | null;
  excludeReservation: ReservationExclusion;
};

async function loadRescheduleSlotContext(
  admin: ReturnType<typeof createAdminClient>,
  original: ReschedulableOriginal,
): Promise<RescheduleSlotContext | null> {
  const { data: studio } = await admin
    .from("studios")
    .select(
      "id, timezone, default_appointment_duration_minutes, buffer_minutes, practitioner_capacity_enabled, practitioner_hours_enabled, public_booking_horizon_months",
    )
    .eq("id", original.studio_id)
    .maybeSingle();
  if (!studio) return null;
  return {
    studio: {
      id: studio.id,
      timezone: studio.timezone,
      default_appointment_duration_minutes:
        studio.default_appointment_duration_minutes,
      buffer_minutes: studio.buffer_minutes,
      practitioner_capacity_enabled:
        studio.practitioner_capacity_enabled === true,
      practitioner_hours_enabled: studio.practitioner_hours_enabled === true,
      public_booking_horizon_months: studio.public_booking_horizon_months,
    },
    durationMinutes: original.duration_minutes,
    practitionerId: original.practitioner_id,
    excludeReservation: {
      sourceKind: "appointment",
      sourceId: original.appointment_id,
    },
  };
}

export type RescheduleSummary = {
  appointmentId: string;
  serviceId: string;
  serviceName: string;
  durationMinutes: number;
  studioId: string;
  studioName: string;
  studioTimezone: string;
  studioPublicBookingHorizonMonths: number;
  startsAt: string;
  status: "confirmed" | "cancelled" | "completed" | "no_show";
  cancellationPolicyText: string | null;
  noShowPolicyText: string | null;
  presentedPolicyHash: string | null;
};

export type FetchRescheduleResult =
  | { ok: true; summary: RescheduleSummary }
  | RescheduleRefusal;

export async function fetchAppointmentForRescheduleAction(
  token: string,
): Promise<FetchRescheduleResult> {
  const gate = await limitTokenRoute({
    routeClass: "reschedule_view",
    token,
    headers: await headers(),
  });
  if (!gate.allowed) return { ok: false, error: RATE_LIMIT_MESSAGE };

  const asserted = await assertReschedulableOriginal(token);
  if (!asserted.ok) {
    return asserted;
  }
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("appointments")
    .select(
      "id, status, starts_at, duration_minutes, service_id, service:services(id, name, default_duration_minutes), studio:studios(id, name, timezone, public_booking_horizon_months, cancellation_policy_text, no_show_policy_text)",
    )
    .eq("id", asserted.original.appointment_id)
    .maybeSingle();
  if (error) {
    logInternal("public_reschedule_fetch_summary_failed", {
      code: dbErrorCode(error),
      appointmentId: asserted.original.appointment_id,
    });
    return { ok: false, error: PUBLIC_RESCHEDULE_GENERIC_ERROR };
  }
  if (!data) return { ok: false, error: PUBLIC_RESCHEDULE_GENERIC_ERROR };

  type Joined = {
    id: string;
    status: "confirmed" | "cancelled" | "completed" | "no_show";
    starts_at: string;
    duration_minutes: number;
    service_id: string | null;
    service:
      | { id: string; name: string; default_duration_minutes: number }
      | Array<{ id: string; name: string; default_duration_minutes: number }>
      | null;
    studio:
      | {
          id: string;
          name: string;
          timezone: string;
          public_booking_horizon_months: number;
          cancellation_policy_text: string | null;
          no_show_policy_text: string | null;
        }
      | Array<{
          id: string;
          name: string;
          timezone: string;
          public_booking_horizon_months: number;
          cancellation_policy_text: string | null;
          no_show_policy_text: string | null;
        }>
      | null;
  };
  const row = data as unknown as Joined;
  const pick = <T>(v: T | T[] | null): T | null =>
    Array.isArray(v) ? (v[0] ?? null) : v;
  const service = pick(row.service);
  const studio = pick(row.studio);
  if (!service || !studio) {
    return { ok: false, error: PUBLIC_RESCHEDULE_GENERIC_ERROR };
  }

  const requiresAck = hasAnyPolicy({
    cancellationPolicyText: studio.cancellation_policy_text,
    noShowPolicyText: studio.no_show_policy_text,
  });
  const presentedPolicyHash = requiresAck
    ? buildPolicySnapshot({
        cancellationPolicyText: studio.cancellation_policy_text,
        noShowPolicyText: studio.no_show_policy_text,
      }).policySnapshotHash
    : null;

  return {
    ok: true,
    summary: {
      appointmentId: row.id,
      serviceId: service.id,
      serviceName: service.name,
      durationMinutes: row.duration_minutes,
      studioId: studio.id,
      studioName: studio.name,
      studioTimezone: studio.timezone,
      studioPublicBookingHorizonMonths: studio.public_booking_horizon_months,
      startsAt: row.starts_at,
      status: row.status,
      cancellationPolicyText: studio.cancellation_policy_text,
      noShowPolicyText: studio.no_show_policy_text,
      presentedPolicyHash,
    },
  };
}

export async function fetchRescheduleSlotsAction(params: {
  token: string;
  date: string;
}): Promise<{ ok: true; slots: Slot[] } | RescheduleRefusal> {
  const gate = await limitTokenRoute({
    routeClass: "reschedule_slots",
    token: params.token,
    headers: await headers(),
  });
  if (!gate.allowed) return { ok: false, error: RATE_LIMIT_MESSAGE };

  const asserted = await assertReschedulableOriginal(params.token);
  if (!asserted.ok) {
    return asserted;
  }
  const admin = createAdminClient();
  const ctx = await loadRescheduleSlotContext(admin, asserted.original);
  if (!ctx) return { ok: false, error: PUBLIC_RESCHEDULE_GENERIC_ERROR };

  const horizon = horizonRangeInStudioTz(
    ctx.studio.timezone,
    ctx.studio.public_booking_horizon_months,
  );
  if (params.date < horizon.minDateStr || params.date > horizon.maxDateStr) {
    return { ok: false, error: "Date is outside the booking window." };
  }

  try {
    const slots = await getAvailableSlots(
      admin,
      ctx.studio,
      params.date,
      ctx.durationMinutes,
      ctx.excludeReservation,
      ctx.practitionerId,
    );
    return { ok: true, slots: filterFutureSlots(slots) };
  } catch (err) {
    if (!(err instanceof Error) || !err.message.startsWith("availability_read_failed:")) throw err;
    logInternal("public_reschedule_slots_read_failed", { studioId: ctx.studio.id });
    return { ok: false, error: PUBLIC_RESCHEDULE_GENERIC_ERROR };
  }
}


const MAX_NEXT_AVAILABLE_SCAN_DAYS = maxPublicBookingHorizonDays() + 14;

export async function fetchNextAvailableDateForRescheduleAction(params: {
  token: string;
  fromDate: string;
}): Promise<{ ok: true; date: string | null } | RescheduleRefusal> {
  const gate = await limitTokenRoute({
    routeClass: "reschedule_slots",
    token: params.token,
    headers: await headers(),
  });
  if (!gate.allowed) return { ok: false, error: RATE_LIMIT_MESSAGE };

  const asserted = await assertReschedulableOriginal(params.token);
  if (!asserted.ok) {
    return asserted;
  }
  const admin = createAdminClient();
  const ctx = await loadRescheduleSlotContext(admin, asserted.original);
  if (!ctx) return { ok: false, error: PUBLIC_RESCHEDULE_GENERIC_ERROR };

  const today = todayInTz(ctx.studio.timezone);
  const horizon = horizonRangeInStudioTz(
    ctx.studio.timezone,
    ctx.studio.public_booking_horizon_months,
  );

  const startDate = params.fromDate < today ? today : params.fromDate;
  if (startDate > horizon.maxDateStr) {
    return { ok: true, date: null };
  }

  const nowRef = new Date();
  const dates: string[] = [];
  let cursor = startDate;
  while (cursor <= horizon.maxDateStr && dates.length < MAX_NEXT_AVAILABLE_SCAN_DAYS) {
    dates.push(cursor);
    cursor = addDays(cursor, 1);
  }
  const grouped = await loadPublicSlotsByDate(
    admin,
    {
      studioId: ctx.studio.id,
      timezone: ctx.studio.timezone,
      publicBookingHorizonMonths: ctx.studio.public_booking_horizon_months,
      bufferMinutes: ctx.studio.buffer_minutes,
      serviceDurationMinutes: ctx.durationMinutes,
      practitionerCapacityEnabled: ctx.studio.practitioner_capacity_enabled,
      practitionerHoursEnabled: ctx.studio.practitioner_hours_enabled,
      practitionerId: ctx.practitionerId,
      excludeReservation: ctx.excludeReservation,
    },
    dates,
    nowRef,
    { stopAfterFirstMatch: true },
  );
  if (!grouped.ok) return { ok: false, error: PUBLIC_RESCHEDULE_GENERIC_ERROR };
  return { ok: true, date: grouped.byDate[0]?.date ?? null };
}

export type ConfirmationEmailStatus = "sent" | "failed" | "disabled";

export type RescheduleResult =
  | {
      ok: true;
      newAppointmentId: string;
      manageUrl: string;
      portalUrl: string | null;
      confirmationEmailStatus: ConfirmationEmailStatus;
    }
  | {
      ok: false;
      error: string;
      code?: "slot_taken" | FreeConsultWaitlistOnlyCode | ClientRescheduleDisabledCode;
    }
  | { ok: false; error: string; code: "same_day"; sameDay: SameDayWarning };

// Security: a forwarded link is not identity; only the signed-in portal client sees other visits.
async function signedInAsAppointmentClient(original: ReschedulableOriginal): Promise<boolean> {
  try {
    const state = await getCurrentPortalSessionState({ recordVisit: false });
    return (
      state.kind === "active" &&
      state.session.clientId === original.client_id &&
      state.session.studioId === original.studio_id
    );
  } catch {
    return false;
  }
}

export async function rescheduleAppointmentViaTokenAction(formData: FormData): Promise<
  RescheduleResult
> {
  const token = stringOrEmpty(formData.get("token"));
  const newStartsAt = stringOrEmpty(formData.get("starts_at"));
  const acknowledged = stringOrEmpty(formData.get("acknowledged_policy"));
  const presentedPolicyHash = stringOrEmpty(
    formData.get("presented_policy_hash"),
  );
  if (!token) return { ok: false, error: "Missing token." };
  if (!newStartsAt) return { ok: false, error: "Pick a time." };

  const gate = await limitTokenRoute({
    routeClass: "reschedule_submit",
    token,
    headers: await headers(),
  });
  if (!gate.allowed) return { ok: false, error: RATE_LIMIT_MESSAGE };

  const asserted = await assertReschedulableOriginal(token);
  if (!asserted.ok) {
    return asserted;
  }

  const admin = createAdminClient();

  const start = new Date(newStartsAt);
  if (Number.isNaN(start.getTime())) {
    return { ok: false, error: "Invalid time." };
  }

  const { data: studioRow, error: studioErr } = await admin
    .from("studios")
    .select("*")
    .eq("id", asserted.original.studio_id)
    .maybeSingle();
  if (studioErr || !studioRow) {
    logInternal("public_reschedule_studio_lookup_failed", {
      code: dbErrorCode(studioErr),
      studioId: asserted.original.studio_id,
      appointmentId: asserted.original.appointment_id,
    });
    return { ok: false, error: PUBLIC_RESCHEDULE_GENERIC_ERROR };
  }

  const { data: clientRowRaw, error: clientErr } = await readWithPreferredName((includePreferred) =>
    admin
      .from("clients")
      .select(`${preferredNameColumn(includePreferred)}name, email, pending_email, first_visit_isolated_at, phone, sms_consent_at, sms_opted_out_at, sms_opt_out_source`)
      .eq("id", asserted.original.client_id)
      .eq("studio_id", asserted.original.studio_id)
      .maybeSingle(),
  );
  const clientRow = clientRowRaw as RescheduleClientRow | null;
  // Security: Delivery only. Never resolve a different client by this address.
  const deliveryEmail = clientRow?.email ?? (clientRow?.first_visit_isolated_at ? clientRow.pending_email : null);
  if (clientErr || !clientRow || !deliveryEmail || deliveryEmail.trim() === "") {
    logInternal("public_reschedule_client_metadata_unavailable", {
      code: dbErrorCode(clientErr),
      studioId: asserted.original.studio_id,
      appointmentId: asserted.original.appointment_id,
      reason: clientErr ? "lookup_failed" : !clientRow ? "missing_row" : "missing_email",
    });
    return { ok: false, error: PUBLIC_RESCHEDULE_GENERIC_ERROR };
  }

  let appOrigin: string;
  try {
    appOrigin = getRequiredAppOrigin();
  } catch (err) {
    logInternal("public_reschedule_app_origin_unresolved", {
      studioId: asserted.original.studio_id,
      appointmentId: asserted.original.appointment_id,
      errorName: err instanceof Error ? err.name : "unknown",
    });
    return { ok: false, error: PUBLIC_RESCHEDULE_GENERIC_ERROR };
  }

  const timezone = (studioRow as { timezone?: string | null }).timezone;
  if (
    timezone &&
    localDateString(new Date(asserted.original.starts_at), timezone) !== localDateString(start, timezone) &&
    (await signedInAsAppointmentClient(asserted.original))
  ) {
    const sameDay = await checkSameDay(admin, {
      studioId: asserted.original.studio_id,
      clientId: asserted.original.client_id,
      timezone,
      proposedStart: start,
      durationMinutes: asserted.original.duration_minutes,
      excludeAppointmentId: asserted.original.appointment_id,
      ack: sameDayAckFrom(formData),
      audience: "client",
    });
    if (sameDay.kind === "warn") {
      return { ok: false, code: "same_day", error: SAME_DAY_FALLBACK_ERROR, sameDay: sameDay.warning };
    }
  }

  const newToken = generateAppointmentToken();

  const cancellationUrl = `${appOrigin}/cancel/${newToken}`;
  const rescheduleUrl = `${appOrigin}/reschedule/${newToken}`;
  const manageUrl = `${appOrigin}/manage/${newToken}`;

  const { data: rpcData, error: rpcErr } = await admin.rpc(
    "reschedule_appointment_v2",
    {
      p_original_appointment_id: asserted.original.appointment_id,
      p_current_cancellation_token_hash: asserted.original.rpc_token_hash,
      p_new_starts_at: start.toISOString(),
      p_new_cancellation_token_hash: hashAppointmentToken(newToken),
      p_acknowledged_policy: acknowledged === "true",
      p_presented_policy_snapshot_hash: presentedPolicyHash || null,
    },
  );

  if (rpcErr) {
    if (rpcErr.code === "23P01" || rpcErr.code === "HB001") {
      console.error(
        JSON.stringify({
          event: "booking_slot_collision",
          studioId: asserted.original.studio_id,
          startsAt: start.toISOString(),
          source: "reschedule",
          timestamp: new Date().toISOString(),
        }),
      );
      return {
        ok: false,
        error: "That time is no longer available. Please choose another time.",
        code: "slot_taken",
      };
    }
    logInternal("public_reschedule_rpc_failed", {
      code: dbErrorCode(rpcErr),
      studioId: asserted.original.studio_id,
      appointmentId: asserted.original.appointment_id,
    });
    return { ok: false, error: PUBLIC_RESCHEDULE_GENERIC_ERROR };
  }

  const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
  if (!row || typeof row.result !== "string") {
    return { ok: false, error: PUBLIC_RESCHEDULE_GENERIC_ERROR };
  }

  if (row.result !== "success") {
    switch (row.result) {
      case "appointment_not_found":
      case "appointment_not_reschedulable":
        return { ok: false, error: PUBLIC_RESCHEDULE_GENERIC_ERROR };
      case "policy_ack_required":
        return { ok: false, error: POLICY_ACK_REQUIRED_ERROR };
      case "policy_changed":
        return { ok: false, error: POLICY_CHANGED_ERROR };
      case "same_time":
        return { ok: false, error: SAME_TIME_ERROR };
      case "outside_horizon":
        return { ok: false, error: "That date is outside the booking window." };
      case "invalid_time":
        return { ok: false, error: "Invalid time." };
      case "studio_closed":
      case "outside_availability":
      case "time_unavailable":
      case "not_a_public_slot":
        return {
          ok: false,
          error: "That time is no longer available. Please choose another time.",
          code: "slot_taken",
        };
      case "payment_state_requires_studio":
        return { ok: false, error: PAYMENT_STATE_ERROR };
      case "reschedule_disabled":
        return {
          ok: false,
          error: clientRescheduleDisabledMessage(null),
          code: CLIENT_RESCHEDULE_DISABLED_CODE,
        };
      case "practitioner_unavailable":
        return { ok: false, error: PRACTITIONER_UNAVAILABLE_ERROR };
      default:
        logInternal("public_reschedule_command_unmapped_code", {
          code: failureCode(null, row.result),
          studioId: asserted.original.studio_id,
        });
        return { ok: false, error: PUBLIC_RESCHEDULE_GENERIC_ERROR };
    }
  }

  const parsed = parseRescheduleSuccessRow(row);
  if (!parsed) {
    logInternal("public_reschedule_malformed_success_row", {
      studioId: asserted.original.studio_id,
      appointmentId: asserted.original.appointment_id,
      missing: missingSuccessFields(row).join(","),
    });
    const salvagedId =
      typeof row.new_appointment_id === "string" ? row.new_appointment_id : null;
    if (!salvagedId) {
      return { ok: false, error: PUBLIC_RESCHEDULE_GENERIC_ERROR };
    }
    return {
      ok: true,
      newAppointmentId: salvagedId,
      manageUrl,
      portalUrl: portalLinkForAppointment(newToken, asserted.original.portal_enabled, "appointments"),
      confirmationEmailStatus: "failed",
    };
  }

  const newAppointmentId = parsed.newAppointmentId;
  const studioId = asserted.original.studio_id;

  async function attempt<T>(
    event: string,
    fallback: T,
    fn: () => Promise<T> | T,
  ): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      logInternal(event, {
        appointmentId: newAppointmentId,
        studioId,
        errorName: err instanceof Error ? err.name : "unknown",
      });
      return fallback;
    }
  }

  const created = {
    id: parsed.newAppointmentId,
    starts_at: parsed.startsAt,
    ends_at: parsed.endsAt,
    duration_minutes: parsed.durationMinutes,
    created_at: parsed.createdAt,
  } as unknown as import("@/lib/types/database").Appointment;

  const assignedPractitionerId = parsed.practitionerId;
  const assignedPractitioner = assignedPractitionerId
    ? await attempt<{ display_name: string | null; email: string | null } | null>(
        "public_reschedule_practitioner_lookup_failed",
        null,
        async () => {
          const { data: pr, error: prErr } = await admin
            .from("practitioners")
            .select("display_name, email")
            .eq("id", assignedPractitionerId)
            .eq("studio_id", asserted.original.studio_id)
            .maybeSingle();
          if (prErr || !pr) {
            logInternal("public_reschedule_practitioner_lookup_failed", {
              code: dbErrorCode(prErr),
              studioId: asserted.original.studio_id,
            });
            return null;
          }
          return pr;
        },
      )
    : null;

  const practitionerDisplayName =
    clientFacingPractitionerName(assignedPractitioner) ?? studioRow.name;

  type ServiceForEmail = Pick<
    import("@/lib/types/database").Service,
    "name" | "default_duration_minutes" | "pre_care_instructions"
  >;
  const serviceRow = parsed.serviceId
    ? await attempt<ServiceForEmail | null>(
        "public_reschedule_service_lookup_failed",
        null,
        async () => {
          const { data } = await admin
            .from("services")
            .select("name, default_duration_minutes, pre_care_instructions")
            .eq("id", parsed.serviceId as string)
            .maybeSingle();
          return (data as ServiceForEmail | null) ?? null;
        },
      )
    : null;

  const fallback = studioRow.confirmation_email_fallback === true;
  const intake = await attempt<{ id: string; url: string } | null>(
    "public_reschedule_intake_failed",
    null,
    async () =>
      (await ensureIntakeForClient({
        studioId: asserted.original.studio_id,
        clientId: asserted.original.client_id,
        appOrigin,
        emailed: !fallback,
      })) as { id: string; url: string } | null,
  );

  const treatmentTimeLine = studioRow.show_treatment_time_to_clients
    ? await attempt<string | null>(
        "public_reschedule_treatment_time_failed",
        null,
        async () =>
          buildTreatmentTimeLine({
            enabled: true,
            client: await loadTreatmentTimeNameFields(admin, asserted.original.studio_id, asserted.original.client_id, clientRow.name),
            context: await getTreatmentTimeContextForEmail(
              asserted.original.studio_id,
              asserted.original.client_id,
            ),
          }),
      )
    : null;

  let confirmationEmailStatus: ConfirmationEmailStatus = "disabled" as ConfirmationEmailStatus;
  const sendEmail = async () => {
    if (studioRow.send_confirmation_emails) {
      const result = await attempt<{ ok: boolean; error?: string; retryable?: boolean }>(
        "public_reschedule_confirmation_email_threw",
        { ok: false, error: "confirmation sender threw", retryable: false },
        async () =>
          sendBookingConfirmationToClient({
        nameReader: admin,
            appointment: created,
            service: serviceRow,
            studio: studioRow,
            practitionerDisplayName,
            clientName: clientRow.name,
            clientEmail: deliveryEmail,
            cancellationUrl,
            rescheduleUrl,
            intakeUrl: intake?.url ?? null,
            treatmentTimeLine,
            appBaseUrl: appOrigin,
          }),
      );
      confirmationEmailStatus = result.ok ? "sent" : "failed";

      await attempt("public_reschedule_email_attempt_write_failed", undefined, () =>
        recordEmailAttempt(admin, created.id, "confirmation", result.ok),
      );
      if (result.ok && fallback && intake) {
        await attempt("public_reschedule_intake_emailed_stamp_failed", undefined, () => stampIntakeLinkEmailed(admin, intake.id));
      }
      if (!result.ok) {
        logEmailFailure({
          appointmentId: created.id,
          emailType: "confirmation",
          error: result.error ?? "unknown",
          retryable: result.retryable ?? false,
          attemptNumber: 1,
        });
      }
    }

  };

  const sendSms = () => attempt("public_reschedule_sms_failed", undefined, () =>
    sendBookingConfirmationSmsToClient({
      admin,
      appointmentId: created.id,
      startsAt: new Date(created.starts_at),
      timezone: studioRow.timezone,
      studio: studioRow,
      client: {
        phone: clientRow.phone,
        sms_consent_at: clientRow.sms_consent_at ?? null,
        sms_opted_out_at: clientRow.sms_opted_out_at ?? null,
        sms_opt_out_source: clientRow.sms_opt_out_source ?? null,
      },
      intakeUrl: intake?.url ?? null,
      manageUrl,
    }),
  );
  await deliverConfirmation({ fallback, sendEmail, sendSms });

  const notificationName = notificationClientName(clientRow);
  await attempt("public_reschedule_notification_failed", undefined, () => {
    const rescheduledText = buildRescheduledText({
      clientName: notificationName,
      fromLabel: formatDayTime(new Date(parsed.originalStartsAt), studioRow.timezone),
      toLabel: formatDayTime(new Date(created.starts_at), studioRow.timezone),
    });
    return recordPractitionerNotification({
      studioId: asserted.original.studio_id,
      practitionerId: assignedPractitionerId,
      eventType: "appointment_rescheduled",
      title: rescheduledText.title,
      body: rescheduledText.body,
      appointmentId: created.id,
      clientId: asserted.original.client_id,
      href: `/calendar/${created.id}`,
    });
  });

  return {
    ok: true,
    newAppointmentId,
    manageUrl,
    portalUrl: portalLinkForAppointment(newToken, asserted.original.portal_enabled, "appointments"),
    confirmationEmailStatus,
  };
}


const REQUIRED_SUCCESS_FIELDS = [
  "new_appointment_id",
  "studio_id",
  "client_id",
  "starts_at",
  "ends_at",
  "duration_minutes",
  "created_at",
  "original_starts_at",
] as const;

type RescheduleSuccess = {
  newAppointmentId: string;
  studioId: string;
  clientId: string;
  serviceId: string | null;
  practitionerId: string | null;
  originalStartsAt: string;
  startsAt: string;
  endsAt: string;
  durationMinutes: number;
  createdAt: string;
};

function missingSuccessFields(row: Record<string, unknown>): string[] {
  return REQUIRED_SUCCESS_FIELDS.filter((f) => {
    const v = row?.[f];
    if (v === null || v === undefined) return true;
    if (f === "duration_minutes") {
      return typeof v !== "number" || !Number.isFinite(v) || v <= 0;
    }
    return typeof v !== "string" || v.trim() === "";
  });
}

function parseRescheduleSuccessRow(
  row: Record<string, unknown>,
): RescheduleSuccess | null {
  if (missingSuccessFields(row).length > 0) return null;
  return {
    newAppointmentId: row.new_appointment_id as string,
    studioId: row.studio_id as string,
    clientId: row.client_id as string,
    serviceId: (row.service_id as string | null) ?? null,
    practitionerId: (row.practitioner_id as string | null) ?? null,
    originalStartsAt: row.original_starts_at as string,
    startsAt: row.starts_at as string,
    endsAt: row.ends_at as string,
    durationMinutes: row.duration_minutes as number,
    createdAt: row.created_at as string,
  };
}

function stringOrEmpty(v: FormDataEntryValue | null): string {
  return typeof v === "string" ? v.trim() : "";
}

function formatDayTime(d: Date, tz: string): string {
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(d);
  return `${day} at ${localTimeString12h(d, tz)}`;
}
