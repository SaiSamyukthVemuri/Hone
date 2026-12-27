"use server";

import { headers } from "next/headers";
import { getNewClientAdmissionMode, newClientMayBook } from "@/lib/booking/new-client-admission";
import { verifySavedBookingCard } from "@/lib/booking/verify-saved-card";
import { clientFacingPractitionerName } from "@/lib/email/client-facing-practitioner-name";
import { loadTreatmentTimeNameFields } from "@/lib/treatment-time/client-first-name";
import { notificationClientName } from "@/lib/notifications/client-name";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { requirePortalSessionForAction } from "@/lib/portal/session";
import { portalPageOwner } from "@/lib/portal/page-owner";
import { PORTAL_PAGE_CHANGED } from "@/lib/portal/page-changed";
import { requireBookingAccessForAction } from "@/lib/booking/booking-access";
import {
  getPortalBookableServices,
  getPortalBookingReadiness,
  getPortalBookingQuote,
  pickPortalBookableService,
  type PortalBookableService,
} from "@/lib/portal/queries";
import { sendBookingConfirmationSmsToClient } from "@/lib/sms/send-appointment";
import { deliverConfirmation } from "@/lib/messages/channel-mode";
import { newBookingEmailRecipients, type StaffRecipient } from "@/lib/booking/new-booking-recipients";
import { getPublicSlots } from "@/lib/booking/public-slots";
import type { Slot } from "@/lib/booking/slots";
import { anyAvailableWithoutHoldServiceId } from "@/lib/booking/any-available";
import { anyAvailableUnionServiceId, loadPublicSlotsByDate } from "@/lib/booking/public-slot-range";
import {
  horizonRangeInStudioTz,
  isWithinPublicBookingHorizon,
  maxPublicBookingHorizonDays,
} from "@/lib/booking/horizon";
import { addDays, localTimeString12h, localDateString, todayInTz, utcInstantFromLocal } from "@/lib/booking/tz";
import {
  generateAppointmentToken,
  hashAppointmentToken,
} from "@/lib/booking/appointment-token";
import type { ConfirmationEmailStatus } from "@/lib/booking/confirmation-presentation";
import { clientOnlineBookingDisabledMessage, clientSelfServicePolicyFromStudio, studioManagesAppointments } from "@/lib/booking/client-self-service-policy";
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
  PORTAL_BOOKING_HOLD_EXPIRED,
  PORTAL_BOOKING_NEW_CLIENTS_CLOSED,
  PORTAL_BOOKING_STEPS_PENDING,
  PORTAL_BOOKING_POLICY_CHANGED,
  type PortalRebookRefusalCode,
} from "@/lib/portal/rebook-copy";
import type { Studio } from "@/lib/types/database";
import { isConsultationService } from "@/lib/booking/consultation";
import { loadOpenHold, otherClientsHoldReservations } from "@/lib/booking/holds";
import { dueTodayLine } from "@/lib/booking/visit-display";
import { loadPendingBookingSteps } from "@/lib/booking/required-steps";
import { parseBookingIntakePolicy } from "@/lib/booking/card-slot-contract";
import { dbErrorCode, failureCode } from "@/lib/logging/error-class";
import { firstBookingSmsFingerprint } from "@/lib/booking/first-booking-sms";
import { recordSmsConsent } from "@/lib/sms/consent-ledger-store";
import { SMS_CONSENT_PURPOSES } from "@/lib/sms/consent-ledger";
import { APPOINTMENT_SMS_CONSENT_VERSION_FIELD, smsConsentWording, type SmsConsentText } from "@/lib/sms/appointment-sms-copy";
import { smsConsentTextSeen } from "@/lib/sms/shared-number-hold";
import { normalizePhoneForSms } from "@/lib/sms/phone";
import { resolveStudioSmsName } from "@/lib/sms/studio-display-name";
import { MARKETING_CONSENT_FIELD, parseMarketingConsent } from "@/lib/booking/marketing-consent";
import { parseReferralSource, type ReferralSourceValue } from "@/lib/booking/referral-source";
import { bookingPolicyAcceptance } from "@/lib/booking/policy-acceptance";
import { checkSameDay, sameDayAckFrom, SAME_DAY_FALLBACK_ERROR, type SameDayWarning } from "@/lib/booking/same-day";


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
      confirmationEmailQueued?: boolean;
      selfService: { cancellation: boolean; reschedule: boolean };
      refreshPage?: boolean;
    }
  | Refusal
  | SameDayRefusal;

export type SameDayRefusal = { ok: false; error: string; code: "same_day"; sameDay: SameDayWarning };

export type PortalVisitWeekResult =
  | { ok: true; days: { date: string; slots: Slot[] }[]; dueLine: string }
  | Refusal;

export type PortalHoldResult =
  | { ok: true; holdId: string; startsAt: string; expiresAt: string }
  | Refusal;

const HOLD_SLOT_CODES = new Set([
  "time_unavailable",
  "outside_availability",
  "studio_closed",
  "invalid_time",
  "not_a_public_slot",
  "slot_held",
  "no_practitioner_available",
]);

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
  // Security: true when the typed address is a client's; told only to that address.
  returningClientMatch?: boolean;
  clientPhone: string | null;
  clientSmsConsentAt: string | null;
  clientSmsOptedOutAt: string | null;
  firstVisit: boolean;
  scopedFirstVisit: boolean;
  firstVisitHoldId: string | null;
  clientSmsOptOutSource: string | null;
};

async function resolvePortalBookingContext(allowFirstVisit = false, holdId: string | null = null): Promise<
  { ok: true; ctx: PortalBookingContext } | Refusal
> {
  const access = allowFirstVisit
    ? await requireBookingAccessForAction(PORTAL_REBOOK_SESSION_EXPIRED, holdId)
    : await requirePortalSessionForAction(PORTAL_REBOOK_SESSION_EXPIRED);
  if (!access.ok) return refuse(access.code, access.error);
  const session = access.session;
  const scoped = "kind" in session && session.kind === "first_visit";
  const firstVisitHoldId = "kind" in session ? session.holdId : null;

  const studioId = session.studioId;
  const clientId = session.clientId;

  const admin = createAdminClient();

  const { data: clientRowRaw, error: clientErr } = await readWithPreferredName((includePreferred) =>
    admin
      .from("clients")
      .select(`${preferredNameColumn(includePreferred)}id, name, email, phone, sms_consent_at, sms_opted_out_at, sms_opt_out_source, archived_at, awaiting_first_booking${scoped ? ", pending_email, first_visit_match_client_id" : ""}`)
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
    sms_opt_out_source?: string | null;
    archived_at: string | null;
    awaiting_first_booking?: boolean | null;
    pending_email?: string | null;
    first_visit_match_client_id?: string | null;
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
  if (scoped && clientRow.awaiting_first_booking !== true) {
    return refuse("session_expired", PORTAL_REBOOK_SESSION_EXPIRED);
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
  // Constraint: studio-managed booking refuses holds and confirmation, first-visit sessions included.
  if (studioManagesAppointments(studioRow)) {
    return refuse("portal_disabled", clientOnlineBookingDisabledMessage((studioRow as { name?: string | null }).name));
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
      clientEmail: (clientRow.email as string | null) ?? clientRow.pending_email ?? null,
      returningClientMatch: scoped && clientRow.email == null && clientRow.first_visit_match_client_id != null,
      clientPhone: (clientRow.phone as string | null) ?? null,
      clientSmsConsentAt: (clientRow.sms_consent_at as string | null) ?? null,
      clientSmsOptedOutAt: (clientRow.sms_opted_out_at as string | null) ?? null,
      firstVisit: clientRow.awaiting_first_booking === true,
      scopedFirstVisit: scoped,
      firstVisitHoldId,
      clientSmsOptOutSource: clientRow.sms_opt_out_source ?? null,
    },
  };
}

async function resolvePortalService(
  studioId: string,
  clientId: string,
  serviceId: string,
  firstVisit = false,
): Promise<{ ok: true; service: PortalBookableService } | Refusal> {
  const services = await getPortalBookableServices(studioId, clientId);
  if (services == null) {
    logRebookError("portal_rebook_service_read_failed", { studioId });
    return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);
  }
  const service = pickPortalBookableService(services, serviceId);
  if (!service || (firstVisit && !isConsultationService(service))) {
    return refuse("service_unavailable", PORTAL_REBOOK_SERVICE_UNAVAILABLE);
  }
  return { ok: true, service };
}

// Constraint: the union is offered only where confirmation resolves it under the hold lock.
function anyAvailableServiceId(
  ctx: { studio: Studio; scopedFirstVisit: boolean },
  serviceId: string,
): string | null {
  const holdPath = ctx.studio.booking_steps_v6_enabled === true || ctx.scopedFirstVisit;
  return holdPath ? anyAvailableUnionServiceId(ctx.studio, serviceId) : anyAvailableWithoutHoldServiceId(ctx.studio, serviceId);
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
    practitionerCapacityEnabled: studio.practitioner_capacity_enabled === true,
    practitionerHoursEnabled: studio.practitioner_hours_enabled === true,
    practitionerChoiceEnabled: studio.public_practitioner_choice_enabled === true,
    anyAvailableServiceId: anyAvailableServiceId(resolved.ctx, service.service.id),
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
      practitionerCapacityEnabled: studio.practitioner_capacity_enabled === true,
      practitionerHoursEnabled: studio.practitioner_hours_enabled === true,
      practitionerChoiceEnabled: studio.public_practitioner_choice_enabled === true,
      anyAvailableServiceId: anyAvailableServiceId(resolved.ctx, service.service.id),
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

export async function loadPortalVisitWeekAction(params: {
  serviceId: string;
  weekStart: string;
}): Promise<PortalVisitWeekResult> {
  const resolved = await resolvePortalBookingContext();
  if (!resolved.ok) return resolved;
  const { studio, clientId } = resolved.ctx;
  if (studio.booking_steps_v6_enabled !== true) return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(params.weekStart) || addDays(params.weekStart, 0) !== params.weekStart) {
    return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);
  }
  const service = await resolvePortalService(studio.id, clientId, params.serviceId, resolved.ctx.firstVisit);
  if (!service.ok) return service;

  const dates = Array.from({ length: 7 }, (_, i) => addDays(params.weekStart, i));
  const admin = createAdminClient();
  const buffer = Math.max(0, studio.buffer_minutes ?? 0);
  const [busy, quote] = await Promise.all([
    otherClientsHoldReservations(admin, {
      studioId: studio.id,
      viewerClientId: clientId,
      fromIso: new Date(utcInstantFromLocal(dates[0]!, "00:00", studio.timezone).getTime() - (24 * 60 + buffer) * 60_000).toISOString(),
      toIso: new Date(utcInstantFromLocal(dates[6]!, "00:00", studio.timezone).getTime() + 36 * 3600 * 1000).toISOString(),
      bufferMinutes: buffer,
    }),
    getPortalBookingQuote(admin, { studioId: studio.id, clientId, serviceId: service.service.id, studioTimezone: studio.timezone }),
  ]);
  if (!busy.ok) return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);

  const range = await loadPublicSlotsByDate(
    admin,
    {
      studioId: studio.id,
      timezone: studio.timezone,
      publicBookingHorizonMonths: studio.public_booking_horizon_months,
      bufferMinutes: studio.buffer_minutes,
      serviceDurationMinutes: service.service.default_duration_minutes,
      practitionerCapacityEnabled: studio.practitioner_capacity_enabled === true,
      practitionerHoursEnabled: studio.practitioner_hours_enabled === true,
      practitionerChoiceEnabled: studio.public_practitioner_choice_enabled === true,
      anyAvailableServiceId: anyAvailableUnionServiceId(studio, service.service.id),
    },
    dates,
    new Date(),
    { blockingHolds: busy.rows },
  );
  if (!range.ok) {
    logRebookError("portal_visit_week_read_failed", { studioId: studio.id });
    return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);
  }
  return {
    ok: true,
    dueLine: quote.ok ? quote.dueLine : dueTodayLine(null),
    days: range.scanned.map((date) => ({
      date,
      slots: range.byDate.find((d) => d.date === date)?.slots ?? [],
    })),
  };
}

export async function holdPortalSlotAction(formData: FormData): Promise<PortalHoldResult> {
  const resolved = await resolvePortalBookingContext();
  if (!resolved.ok) return resolved;
  const { studio, clientId } = resolved.ctx;
  if (formData.get("page_owner") !== portalPageOwner({ studioId: studio.id, clientId })) {
    return refuse("unavailable", PORTAL_PAGE_CHANGED);
  }
  if (studio.booking_steps_v6_enabled !== true) {
    return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);
  }
  if (resolved.ctx.firstVisit && !newClientMayBook(await getNewClientAdmissionMode(studio))) {
    return refuse("new_clients_closed", PORTAL_BOOKING_NEW_CLIENTS_CLOSED);
  }
  const serviceId = trimmed(formData.get("serviceId"));
  const start = new Date(trimmed(formData.get("startsAt")));
  if (!serviceId || Number.isNaN(start.getTime())) {
    return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);
  }
  const service = await resolvePortalService(studio.id, clientId, serviceId, resolved.ctx.firstVisit);
  if (!service.ok) return service;

  const { data, error } = await createAdminClient().rpc("create_public_booking_hold", {
    p_studio_id: studio.id,
    p_client_id: clientId,
    p_service_id: serviceId,
    p_starts_at: start.toISOString(),
    p_practitioner_id: null,
  });
  const row = (Array.isArray(data) ? data[0] : data) as
    | { result: string; hold_id: string | null; starts_at: string | null; expires_at: string | null }
    | null;
  if (error || !row) {
    logRebookError("portal_hold_failed", { studioId: studio.id, code: failureCode(error, null, "no_result") });
    return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);
  }
  if (row.result === "created" && row.hold_id && row.starts_at && row.expires_at) {
    return { ok: true, holdId: row.hold_id, startsAt: row.starts_at, expiresAt: row.expires_at };
  }
  if (HOLD_SLOT_CODES.has(row.result)) return refuse("slot_taken", PORTAL_REBOOK_SLOT_TAKEN);
  if (row.result === "outside_horizon") return refuse("outside_window", PORTAL_REBOOK_OUTSIDE_WINDOW);
  if (row.result === "invalid_service") return refuse("service_unavailable", PORTAL_REBOOK_SERVICE_UNAVAILABLE);
  if (row.result === "new_client_admission_refused") return refuse("new_clients_closed", PORTAL_BOOKING_NEW_CLIENTS_CLOSED);
  logRebookError("portal_hold_refused", { studioId: studio.id, code: row.result });
  return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);
}

export async function releasePortalHoldAction(formData: FormData): Promise<{ ok: boolean }> {
  const access = await requirePortalSessionForAction(PORTAL_REBOOK_SESSION_EXPIRED);
  if (!access.ok) return { ok: false };
  const holdId = trimmed(formData.get("holdId"));
  if (!holdId) return { ok: false };
  const { data, error } = await createAdminClient().rpc("release_public_booking_hold", {
    p_hold_id: holdId,
    p_client_id: access.session.clientId,
  });
  if (error) {
    logRebookError("portal_hold_release_failed", { code: dbErrorCode(error) });
    return { ok: false };
  }
  return { ok: data === true };
}

export async function bookAnotherAppointmentAction(
  formData: FormData,
): Promise<PortalRebookResult> {
  const resolved = await resolvePortalBookingContext(true, trimmed(formData.get("holdId")));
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
    clientSmsOptOutSource,
  } = resolved.ctx;

  const stepsRequired = studio.booking_steps_v6_enabled === true || resolved.ctx.scopedFirstVisit;
  // Security: a held booking is bound to its client by the hold; without one, the page must name the client.
  if (!stepsRequired && formData.get("page_owner") !== portalPageOwner({ studioId: studio.id, clientId })) {
    return refuse("unavailable", PORTAL_PAGE_CHANGED);
  }
  if (resolved.ctx.firstVisit && !newClientMayBook(await getNewClientAdmissionMode(studio))) {
    return refuse("new_clients_closed", PORTAL_BOOKING_NEW_CLIENTS_CLOSED);
  }
  const holdId = trimmed(formData.get("holdId"));
  let serviceId = trimmed(formData.get("serviceId"));
  let startsAtRaw = trimmed(formData.get("startsAt"));
  let chosenPractitionerId: string | null = null;
  const notes = nullable(formData.get("notes"));
  if (resolved.ctx.scopedFirstVisit && holdId !== resolved.ctx.firstVisitHoldId) {
    return refuse("session_expired", PORTAL_REBOOK_SESSION_EXPIRED);
  }
  if (stepsRequired) {
    if (!holdId) return refuse("steps_pending", PORTAL_BOOKING_STEPS_PENDING);
    const held = await loadOpenHold(createAdminClient(), { studioId: studio.id, clientId, holdId });
    if (!held.ok) return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);
    if (!held.hold) return refuse("hold_expired", PORTAL_BOOKING_HOLD_EXPIRED);
    const steps = await loadPendingBookingSteps(studio.id, clientId);
    if (!steps.ok) return refuse("unavailable", PORTAL_REBOOK_GENERIC_REFUSAL);
    if (!steps.steps.complete) return refuse("steps_pending", PORTAL_BOOKING_STEPS_PENDING);
    serviceId = held.hold.serviceId;
    startsAtRaw = held.hold.startsAt;
    chosenPractitionerId = held.hold.practitionerId;
  }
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

  const service = await resolvePortalService(studio.id, clientId, serviceId, resolved.ctx.firstVisit);
  if (!service.ok) return service;

  const admin = createAdminClient();

  let referralSource: ReferralSourceValue | null = null;
  let marketingConsent: boolean | null = null;
  let smsPhone: string | null = null;
  let smsTextSeen: SmsConsentText | null = null;
  if (stepsRequired && resolved.ctx.firstVisit) {
    try {
      referralSource = parseReferralSource(formData.get("referral_source"));
    } catch {
      return refuse("unavailable", "Please choose a referral option from the list or leave it blank.");
    }
    const marketing = formData.get(MARKETING_CONSENT_FIELD);
    if (marketing === "true" || marketing === "false") {
      marketingConsent = parseMarketingConsent(marketing);
    }
    const smsFingerprint = formData.get("sms_phone_fingerprint");
    // Security: consent counts only for a wording Hone shows; another version records nothing.
    if (smsFingerprint !== null) {
      smsTextSeen = smsConsentTextSeen(formData.get(APPOINTMENT_SMS_CONSENT_VERSION_FIELD), await resolveStudioSmsName(admin, studio));
    }
    if (smsFingerprint !== null && !smsTextSeen) {
      logRebookError("portal_rebook_sms_consent_version_mismatch", { studioId: studio.id });
    }
    if (smsFingerprint !== null && smsTextSeen) {
      const currentFingerprint = await firstBookingSmsFingerprint(admin, {
        phone: clientPhone,
        sms_consent_at: clientSmsConsentAt,
        sms_opted_out_at: clientSmsOptedOutAt,
      });
      if (!currentFingerprint || currentFingerprint !== smsFingerprint) {
        return refuse("unavailable", "We couldn't verify the phone for text consent. Reload the page or leave the box unchecked.");
      }
      smsPhone = clientPhone;
    }
  }

  if (!stepsRequired) try {
    const slots = await getPublicSlots(admin, studio, localDateString(start, studio.timezone), service.service);

    const offered = slots.some(
      (s) => new Date(s.start).getTime() === start.getTime(),
    );
    if (!offered) return refuse("slot_taken", PORTAL_REBOOK_SLOT_TAKEN);
  } catch (err) {
    if (!(err instanceof Error) || !err.message.startsWith("availability_read_failed:")) throw err;
    logRebookError("portal_rebook_advisory_read_failed", { studioId: studio.id });
  }

  // Security: only a signed-in portal client is warned; a first-visit capability is not checked.
  if (!resolved.ctx.scopedFirstVisit) {
    const sameDay = await checkSameDay(admin, {
      studioId: studio.id,
      clientId,
      timezone: studio.timezone,
      proposedStart: start,
      durationMinutes: service.service.default_duration_minutes,
      ack: sameDayAckFrom(formData),
      audience: "client",
    });
    if (sameDay.kind === "warn") {
      return { ok: false, code: "same_day", error: SAME_DAY_FALLBACK_ERROR, sameDay: sameDay.warning };
    }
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

  if (studio.booking_all_card_mode != null && !await verifySavedBookingCard(studio.id, clientId, studio.booking_all_card_mode)) {
    return refuse("steps_pending", "We could not verify your saved card. Review your payment method in the portal and try again.");
  }
  const appointmentToken = generateAppointmentToken();
  const { data: rpcRows, error: rpcErr } = stepsRequired
    ? await admin.rpc("confirm_public_booking_hold_with_policy", {
        p_hold_id: holdId,
        p_client_id: clientId,
        p_cancellation_token_hash: hashAppointmentToken(appointmentToken),
        p_notes: notes,
        p_referral_source: referralSource,
        p_first_visit_sms_phone: smsPhone,
        p_first_visit_marketing_consent: marketingConsent,
        ...bookingPolicyAcceptance(formData, await headers()),
      })
    : await admin.rpc("create_public_appointment", {
        p_studio_id: studio.id,
        p_client_id: clientId,
        p_service_id: serviceId,
        p_starts_at: start.toISOString(),
        p_cancellation_token_hash: hashAppointmentToken(appointmentToken),
        p_notes: notes,
        p_referral_source: null,
      });

  const commandRow = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
  const commandResult = (commandRow?.result as string | undefined) ?? null;
  const createdId =
    commandResult === "created" && commandRow?.appointment_id
      ? (commandRow.appointment_id as string)
      : null;

  if (rpcErr?.code === "HB071") return refuse("steps_pending", "Save and authorize a valid card in your portal before confirming.");
  if (rpcErr || !createdId) {
    const collided = rpcErr?.code === "23P01" || rpcErr?.code === "HB001";
    const SLOT_CODES = new Set([
      "time_unavailable",
      "outside_availability",
      "studio_closed",
      "invalid_time",
      "not_a_public_slot",
      "no_practitioner_available",
    ]);
    if (collided || (commandResult != null && SLOT_CODES.has(commandResult))) {
      logRebookError("portal_rebook_slot_rejected", {
        studioId: studio.id,
        code: failureCode(rpcErr, commandResult),
      });
      return refuse("slot_taken", PORTAL_REBOOK_SLOT_TAKEN);
    }
    if (commandResult === "new_client_admission_refused") {
      return refuse("new_clients_closed", PORTAL_BOOKING_NEW_CLIENTS_CLOSED);
    }
    if (commandResult === "hold_expired" || commandResult === "hold_released" || commandResult === "hold_consumed" || commandResult === "hold_not_found") {
      return refuse("hold_expired", PORTAL_BOOKING_HOLD_EXPIRED);
    }
    if (commandResult === "policy_changed") {
      return refuse("policy_changed", PORTAL_BOOKING_POLICY_CHANGED);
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
  type AssignedPractitioner = StaffRecipient;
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

  if (resolved.ctx.scopedFirstVisit) {
    await postCommit("portal_rebook_booking_session_revoke_threw", undefined, async () => {
      const { error } = await admin.from("client_portal_sessions").update({ revoked_at: new Date().toISOString() })
        .eq("client_id", clientId).eq("studio_id", studio.id).eq("scope", "booking").is("revoked_at", null);
      if (error) logRebookError("portal_rebook_booking_session_revoke_failed", { code: dbErrorCode(error) });
    });
  }

  const fallback = studio.confirmation_email_fallback === true;

  // Constraint: a studio that does not ask for the intake online gets no intake link or request.
  const intake = parseBookingIntakePolicy(studio.booking_intake_policy) === "not_requested"
    ? null
    : await postCommit<{ id: string; url: string } | null>(
        "portal_rebook_intake_threw",
        null,
        () => ensureIntakeForClient({ studioId: studio.id, clientId, appOrigin, emailed: !fallback }),
      );

  const sendClientConfirmation = async (): Promise<ConfirmationEmailStatus> => {
    let status: ConfirmationEmailStatus = "disabled";
    if (studio.send_confirmation_emails && !clientEmail) {
      status = "failed";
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
            returningClientMatch: resolved.ctx.returningClientMatch === true,
          }),
      );
      status = result.ok ? "sent" : "failed";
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

    return status;
  };
  const emailInBackground = resolved.ctx.scopedFirstVisit && studio.send_confirmation_emails === true && clientEmail !== null;
  let confirmationEmailQueued = false as boolean;
  let confirmationEmailStatus = "disabled" as ConfirmationEmailStatus;
  const sendEmail = async () => {
    // Constraint: a first-visit booking confirms at once; its confirmation email follows after.
    if (emailInBackground) {
      confirmationEmailQueued = true;
      after(() => postCommit("portal_rebook_background_email_threw", undefined, sendClientConfirmation));
    } else confirmationEmailStatus = await sendClientConfirmation();
  };

  const firstVisitSmsConsentAt = (commandRow?.first_visit_sms_consent_at as string | null | undefined) ?? null;
  if (smsPhone && smsTextSeen && firstVisitSmsConsentAt) {
    const agreedPhone = smsPhone;
    const agreedText = smsTextSeen;
    await postCommit("portal_rebook_sms_consent_ledger_threw", undefined, async () => {
      const recorded = await recordSmsConsent(admin, {
        studioId: studio.id,
        clientId,
        agreedPhone: normalizePhoneForSms(agreedPhone) ?? "",
        purposes: SMS_CONSENT_PURPOSES,
        wordingText: smsConsentWording(agreedText),
        wordingVersion: agreedText.version,
        source: "public_booking",
      });
      // Constraint: before 0409 is applied the stamped client row is the consent record, as on the booking page.
      if (!recorded.ok && !recorded.notApplied) {
        logRebookError("portal_rebook_sms_consent_ledger_failed", { studioId: studio.id, code: recorded.code });
      }
    });
  }

  const sendSms = () => postCommit("portal_rebook_confirmation_sms_threw", undefined, () =>
    sendBookingConfirmationSmsToClient({
      admin,
      appointmentId: createdId,
      startsAt: start,
      timezone: studio.timezone,
      studio,
      client: {
        phone: clientPhone,
        sms_consent_at: (commandRow?.first_visit_sms_consent_at as string | null | undefined) ?? clientSmsConsentAt,
        sms_opted_out_at: clientSmsOptedOutAt,
        sms_opt_out_source: clientSmsOptOutSource,
      },
      intakeUrl: intake?.url ?? null,
      manageUrl,
    }),
  );
  await deliverConfirmation({ fallback, sendEmail, sendSms });

  if (studio.notify_practitioner_on_new_booking !== false) {
    const recipients = await postCommit<StaffRecipient[]>("portal_rebook_recipients_threw", assignedPractitioner?.email ? [assignedPractitioner] : [], () =>
      newBookingEmailRecipients(admin, {
        studioId: studio.id,
        assigned: assignedPractitioner,
        assignedByHone: studio.practitioner_capacity_enabled !== true && chosenPractitionerId === null &&
          anyAvailableServiceId(resolved.ctx, service.service.id) !== null,
      }),
    );
    for (const recipient of recipients) {
      await postCommit("portal_rebook_practitioner_email_threw", undefined, () =>
        sendBookingNotificationToPractitioner({
        nameReader: admin,
          appointment: created,
          service: service.service,
          studio,
          practitionerName:
            recipient.display_name?.trim() ||
            recipient.email ||
            "Practitioner",
          practitionerEmail: recipient.email as string,
          clientName,
          clientEmail: clientEmail ?? "",
          clientPhone,
          notes,
          appointmentUrl: `${appOrigin}/calendar/${createdId}`,
          referralSourceLabel: null,
        }),
      );
    }
  }

  await postCommit("portal_rebook_revalidate_threw", undefined, () => {
    after(() => postCommit("portal_rebook_revalidate_threw", undefined, () => {
      revalidatePath("/portal");
      revalidatePath("/calendar");
      revalidatePath("/calendar/upcoming");
    }));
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
    confirmationEmailQueued,
    selfService: {
      cancellation: selfServicePolicy.cancellation,
      reschedule: selfServicePolicy.reschedule,
    },
    // Constraint: a refresh sees a held booking's consumed hold and unmounts its confirmation.
    refreshPage: !stepsRequired,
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
