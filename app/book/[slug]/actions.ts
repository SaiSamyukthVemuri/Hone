"use server";

import { verifySavedBookingCard } from "@/lib/booking/verify-saved-card";
import { resolveStudioSmsName } from "@/lib/sms/studio-display-name";
import { clientFacingPractitionerName } from "@/lib/email/client-facing-practitioner-name";
import { loadTreatmentTimeNameFields } from "@/lib/treatment-time/client-first-name";
import { loadCommunicationName } from "@/lib/clients/communication-name-loader";
import { notificationClientName } from "@/lib/notifications/client-name";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { CLIENT_NAME_MAX, CLIENT_NAME_TOO_LONG } from "@/lib/clients/identity";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin-server";
import {
  limitPublicSlots,
  limitPublicBooking,
  RATE_LIMIT_MESSAGE,
} from "@/lib/rate-limit/public";
import { getStudioBySlug } from "@/lib/booking/queries";
import { loadPublicSlotsByDate } from "@/lib/booking/public-slot-range";
import { throwIfSlotReadFaulted } from "@/lib/booking/e2e-slot-read-fault";
import {
  filterFutureSlots,
  getAvailableSlots,
  type Slot,
} from "@/lib/booking/slots";
import {
  isPubliclyBookable,
  UNAVAILABLE_PUBLIC_BOOKING_MESSAGE,
} from "@/lib/booking/readiness";
import {
  generateAppointmentToken,
  hashAppointmentToken,
} from "@/lib/booking/appointment-token";
import type { ConfirmationEmailStatus } from "@/lib/booking/confirmation-presentation";
import {
  parseReferralSource,
  referralSourceLabel,
} from "@/lib/booking/referral-source";
import { localTimeString12h } from "@/lib/booking/tz";
import { recordPractitionerNotification } from "@/lib/notifications/practitioner-notifications";
import { buildBookedText } from "@/lib/notifications/notification-text";
import { addDays, localDateString, todayInTz } from "@/lib/booking/tz";
import {
  horizonRangeInStudioTz,
  isWithinPublicBookingHorizon,
  maxPublicBookingHorizonDays,
} from "@/lib/booking/horizon";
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
} from "@/lib/email/send-appointment";
import { sendBookingConfirmationSmsToClient } from "@/lib/sms/send-appointment";
import { confirmationRecoveryProof } from "@/lib/sms/confirmation-recovery";
import { clientNotice } from "@/lib/email/client-notice";
import { stampPublicBookingConsent } from "@/lib/booking/public-consent-stamp";
import { recordSmsConsent } from "@/lib/sms/consent-ledger-store";
import { APPOINTMENT_SMS_CONSENT_VERSION_FIELD, smsConsentWording } from "@/lib/sms/appointment-sms-copy";
import { smsConsentTextSeen, studioTextingName } from "@/lib/sms/shared-number-hold";
import { confirmedPilotName, consentPurposes, matchingScopedText, readClientAvailability, smsAvailabilityStillCurrent } from "@/lib/sms/client-sms-availability";
import { isTextablePhone, SMS_CA_US_ONLY } from "@/lib/sms/phone";
import { normalizePhoneForMatch, normalizePhoneForSms } from "@/lib/sms/twilio";
import { isBookableByNewClient } from "@/lib/booking/consultation";
import {
  getNewClientAdmissionMode,
  newClientAdmissionLegacyBridgeWaitlist,
  NEW_CLIENT_ADMISSION_CLOSED_REFUSAL,
  NEW_CLIENT_ADMISSION_REFUSAL_CODE,
  newClientAdmissionRefusesOutright,
  newClientMayBook,
  readClosedInvitedBookingRule,
} from "@/lib/booking/new-client-admission";
import {
  clientManagePageAllowed,
  clientOnlineBookingDisabledMessage,
  clientSelfServicePolicyFromStudio,
  studioManagesAppointments,
} from "@/lib/booking/client-self-service-policy";
import {
  NEW_CLIENT_WAITLIST_BOOKING_REFUSAL,
  NEW_CLIENT_WAITLIST_REFUSAL_CODE,
} from "@/lib/booking/new-client-waitlist";
import {
  authorizeInvitationForBooking,
  consumeInvitationForBooking,
  type BookingAuthorization,
} from "@/lib/booking/waitlist-invitation";
import {
  buildBookingMarketingConsentRow,
  MARKETING_CONSENT_FIELD,
  parseMarketingConsent,
} from "@/lib/booking/marketing-consent";
import { dispatchBookingConversion } from "@/lib/conversion/dispatch";
import { normalizeWaitlistBookingResult } from "@/lib/booking/waitlist-atomic-result";
import { waitlistBookingCommandEnabled } from "@/lib/booking/waitlist-booking-command";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { hashFingerprint } from "@/lib/portal/tokens";
import { dbErrorCode, failureCode } from "@/lib/logging/error-class";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const PUBLIC_BOOKING_GENERIC_ERROR =
  "We couldn't complete your booking. Please try again or contact the studio.";

function archivedClientCollisionError(studioName: string): string {
  return `We couldn't complete this booking with those details. Please contact ${studioName} or use a different email.`;
}

const EXISTING_CLIENT_NO_MATCH_ERROR =
  "We couldn't match this as an existing client. Please book a consultation as a new client or contact the studio.";

const NEW_CLIENT_MUST_BOOK_CONSULTATION_ERROR =
  "New clients must book a consultation first.";

const MISSING_CLIENT_TYPE_ERROR =
  "Please choose whether you are a new or existing client.";

function logInternalBookingError(event: string, detail: unknown) {
  try {
    console.error(
      JSON.stringify({ event, detail, timestamp: new Date().toISOString() }),
    );
  } catch {
    console.error(event, detail);
  }
}

function normalizeEmail(raw: string): string | null {
  const norm = raw.trim().toLowerCase();
  return norm.length === 0 ? null : norm;
}

export async function fetchPublicSlotsAction(params: {
  slug: string;
  serviceId: string;
  date: string;
  week?: boolean;
}): Promise<{ ok: true; slots: Slot[]; days?: { date: string; slots: Slot[] }[] } | { ok: false; error: string }> {
  const slotGate = await limitPublicSlots({
    headers: await headers(),
    slug: params.slug,
  });
  if (!slotGate.allowed) {
    return { ok: false, error: RATE_LIMIT_MESSAGE };
  }

  const studio = await getStudioBySlug(params.slug);
  if (!studio) return { ok: false, error: "Studio not found." };
  if (studioManagesAppointments(studio)) return { ok: false, error: clientOnlineBookingDisabledMessage(studio.name) };

  const horizon = horizonRangeInStudioTz(
    studio.timezone,
    studio.public_booking_horizon_months,
  );
  if (params.date < horizon.minDateStr || params.date > horizon.maxDateStr) {
    return { ok: false, error: "Date is outside the booking window." };
  }

  const admin = createAdminClient();

  const ready = await loadPublicReadiness(admin, studio.id);
  if (!ready.bookable) {
    return { ok: false, error: UNAVAILABLE_PUBLIC_BOOKING_MESSAGE };
  }

  const { data: service, error } = await admin
    .from("services")
    .select("default_duration_minutes")
    .eq("id", params.serviceId)
    .eq("studio_id", studio.id)
    .eq("active", true)
    .maybeSingle();
  if (error) {
    logInternalBookingError("public_slots_service_lookup_failed", {
      code: dbErrorCode(error),
      studioId: studio.id,
    });
    return { ok: false, error: PUBLIC_BOOKING_GENERIC_ERROR };
  }
  if (!service) return { ok: false, error: "Service not found." };

  try {
    throwIfSlotReadFaulted(params.slug);
    if (params.week === true) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(params.date) ||
          !Number.isFinite(Date.parse(params.date)) || addDays(params.date, 0) !== params.date) {
        return { ok: false, error: "Choose a valid date." };
      }
      const dates = Array.from({ length: 7 }, (_, i) => addDays(params.date, i))
        .filter((day) => day <= horizon.maxDateStr);
      const range = await loadPublicSlotsByDate(admin, {
        studioId: studio.id,
        timezone: studio.timezone,
        publicBookingHorizonMonths: studio.public_booking_horizon_months,
        bufferMinutes: studio.buffer_minutes,
        serviceDurationMinutes: service.default_duration_minutes,
      }, dates);
      if (!range.ok) return { ok: false, error: PUBLIC_BOOKING_GENERIC_ERROR };
      const days = range.scanned.map((date) => ({
        date,
        slots: range.byDate.find((d) => d.date === date)?.slots ?? [],
      }));
      return { ok: true, slots: days[0]?.slots ?? [], days };
    }
    const slots = await getAvailableSlots(
      admin,
      {
        id: studio.id,
        timezone: studio.timezone,
        default_appointment_duration_minutes:
          studio.default_appointment_duration_minutes,
        buffer_minutes: studio.buffer_minutes,
      },
      params.date,
      service.default_duration_minutes,
    );
    return { ok: true, slots: filterFutureSlots(slots) };
  } catch (err) {
    if (!(err instanceof Error) || !err.message.startsWith("availability_read_failed:")) throw err;
    logInternalBookingError("public_slots_availability_read_failed", { studioId: studio.id });
    return { ok: false, error: PUBLIC_BOOKING_GENERIC_ERROR };
  }
}


const MAX_NEXT_AVAILABLE_SCAN_DAYS = maxPublicBookingHorizonDays() + 14;

export async function fetchNextAvailableDateAction(params: {
  slug: string;
  serviceId: string;
  fromDate: string;
}): Promise<
  { ok: true; date: string | null } | { ok: false; error: string }
> {
  const slotGate = await limitPublicSlots({
    headers: await headers(),
    slug: params.slug,
  });
  if (!slotGate.allowed) {
    return { ok: false, error: RATE_LIMIT_MESSAGE };
  }

  const studio = await getStudioBySlug(params.slug);
  if (!studio) return { ok: false, error: "Studio not found." };
  if (studioManagesAppointments(studio)) return { ok: false, error: clientOnlineBookingDisabledMessage(studio.name) };

  const admin = createAdminClient();

  const ready = await loadPublicReadiness(admin, studio.id);
  if (!ready.bookable) {
    return { ok: false, error: UNAVAILABLE_PUBLIC_BOOKING_MESSAGE };
  }

  const { data: service, error: svcErr } = await admin
    .from("services")
    .select("default_duration_minutes")
    .eq("id", params.serviceId)
    .eq("studio_id", studio.id)
    .eq("active", true)
    .maybeSingle();
  if (svcErr) {
    logInternalBookingError("public_next_available_service_lookup_failed", {
      code: dbErrorCode(svcErr),
      studioId: studio.id,
    });
    return { ok: false, error: PUBLIC_BOOKING_GENERIC_ERROR };
  }
  if (!service) return { ok: false, error: "Service not found." };

  const today = todayInTz(studio.timezone);
  const horizon = horizonRangeInStudioTz(
    studio.timezone,
    studio.public_booking_horizon_months,
  );

  const startDate =
    params.fromDate < today ? today : params.fromDate;
  if (startDate > horizon.maxDateStr) {
    return { ok: true, date: null };
  }

  const dates: string[] = [];
  let cursor = startDate;
  while (cursor <= horizon.maxDateStr && dates.length < MAX_NEXT_AVAILABLE_SCAN_DAYS) {
    dates.push(cursor);
    cursor = addDays(cursor, 1);
  }

  const nowRef = new Date();

  const range = await loadPublicSlotsByDate(
    admin,
    {
      studioId: studio.id,
      timezone: studio.timezone,
      publicBookingHorizonMonths: studio.public_booking_horizon_months,
      bufferMinutes: studio.buffer_minutes,
      serviceDurationMinutes: service.default_duration_minutes,
    },
    dates,
    nowRef,
    { stopAfterFirstMatch: true },
  );

  if (!range.ok) {
    logInternalBookingError("public_next_available_range_read_failed", {
      studioId: studio.id,
    });
    return { ok: false, error: PUBLIC_BOOKING_GENERIC_ERROR };
  }

  return { ok: true, date: range.byDate[0]?.date ?? null };
}

export type PublicBookResult =
  | {
      ok: true;
      appointmentId: string;
      manageUrl: string | null;
      confirmationEmailStatus: ConfirmationEmailStatus;
      smsConsentNotSaved: boolean;
      selfService: { cancellation: boolean; reschedule: boolean };
    }
  | {
      ok: false;
      error: string;
      code?:
        | "slot_taken"
        | "booking_steps_required"
        | typeof NEW_CLIENT_WAITLIST_REFUSAL_CODE
        | typeof NEW_CLIENT_ADMISSION_REFUSAL_CODE
        | "invitation_card_required"
        | "invitation_refused"
        | "invitation_consumed"
        | "invitation_booking_indeterminate"
        | "invitation_already_booked";
      startsAt?: string;
    };

const PUBLIC_BOOKING_SMS_CA_US_ONLY = `${SMS_CA_US_ONLY} Enter one, or untick the text message option.`;

export async function publicBookAppointmentAction(formData: FormData): Promise<PublicBookResult> {
  const slug = trimmed(formData.get("slug"));
  const serviceId = trimmed(formData.get("service_id"));
  const startsAtRaw = trimmed(formData.get("starts_at"));
  const name = trimmed(formData.get("name"));
  const email = trimmed(formData.get("email")).toLowerCase();
  const smsConsent = formData.get("sms_consent") === "true";
  const marketingConsent = parseMarketingConsent(
    formData.get(MARKETING_CONSENT_FIELD),
  );
  const phone = nullable(formData.get("phone"));
  const notes = nullable(formData.get("notes"));
  let referralSource: string | null = null;
  try {
    referralSource = parseReferralSource(formData.get("referral_source"));
  } catch {
    return {
      ok: false,
      error: "We couldn't read your booking form. Please refresh and try again.",
    };
  }

  const rawClientType = trimmed(formData.get("client_type"));
  const clientType: "new" | "existing" | null =
    rawClientType === "new"
      ? "new"
      : rawClientType === "existing"
        ? "existing"
        : null;
  if (clientType == null) {
    return { ok: false, error: MISSING_CLIENT_TYPE_ERROR };
  }

  if (!slug || !serviceId || !startsAtRaw)
    return { ok: false, error: "Missing booking details." };
  if (!name) return { ok: false, error: "Your name is required." };
  if (name.length > CLIENT_NAME_MAX) return { ok: false, error: CLIENT_NAME_TOO_LONG };
  if (!EMAIL_RE.test(email))
    return { ok: false, error: "Enter a valid email address." };
  if (!phone) {
    return { ok: false, error: "Please enter a phone number." };
  }
  if (smsConsent && !isTextablePhone(phone)) {
    return { ok: false, error: PUBLIC_BOOKING_SMS_CA_US_ONLY };
  }

  const bookGate = await limitPublicBooking({
    headers: await headers(),
    slug,
    email,
  });
  if (!bookGate.allowed) {
    return { ok: false, error: RATE_LIMIT_MESSAGE };
  }

  const studio = await getStudioBySlug(slug);
  if (!studio) return { ok: false, error: "Studio not found." };
  if (studioManagesAppointments(studio)) return { ok: false, error: clientOnlineBookingDisabledMessage(studio.name) };
  const invitationToken = trimmed(formData.get("invitation_token"));
  const invitationCapability = trimmed(formData.get("invitation_capability"));
  // Security: on V6 only a new client with both invitation halves continues, to the exact-slot check below.
  if (studio.booking_steps_v6_enabled === true && !(clientType === "new" && invitationToken && invitationCapability)) {
    return { ok: false, code: "booking_steps_required", error: "This studio's booking process has changed. Open the studio's booking page to continue." };
  }

  const clientSelfService = clientSelfServicePolicyFromStudio(studio);
  if (clientType === "existing" && !clientSelfService.portal) {
    return { ok: false, error: clientOnlineBookingDisabledMessage(studio.name) };
  }

  let invitationAuth: BookingAuthorization | null = null;

  const invitationPresented = Boolean(invitationToken) || Boolean(invitationCapability);
  const admission = await getNewClientAdmissionMode(studio);
  const admissionGateApplies = !newClientMayBook(admission);

  const closedInvitedBookingAllowed =
    clientType === "new" &&
    admission.ok &&
    admission.mode === "closed" &&
    Boolean(invitationToken) &&
    Boolean(invitationCapability) &&
    (await readClosedInvitedBookingRule()) === "applied";
  if (
    clientType === "new" &&
    newClientAdmissionRefusesOutright(admission) &&
    !closedInvitedBookingAllowed
  ) {
    return {
      ok: false,
      error: NEW_CLIENT_ADMISSION_CLOSED_REFUSAL,
      code: NEW_CLIENT_ADMISSION_REFUSAL_CODE,
    };
  }

  if (clientType === "new" && (admissionGateApplies || invitationPresented)) {
    if (invitationToken && invitationCapability) {
      const requestedStartsAt = new Date(startsAtRaw);
      if (!Number.isNaN(requestedStartsAt.getTime())) {
        invitationAuth = await authorizeInvitationForBooking({
          rawToken: invitationToken,
          studioId: studio.id,
          studioTimezone: studio.timezone,
          requestedServiceId: serviceId,
          requestedStartsAt,
          submittedEmail: email,
        });
      }
    }

    if (!invitationAuth || invitationAuth.kind !== "authorized") {
      const refusedOnAdmission = admissionGateApplies && !invitationToken;
      return {
        ok: false,
        error: refusedOnAdmission
          ? NEW_CLIENT_WAITLIST_BOOKING_REFUSAL
          : "This invitation doesn't cover that booking. Please use the link and time from your invitation email.",
        code: refusedOnAdmission
          ? NEW_CLIENT_WAITLIST_REFUSAL_CODE
          : "invitation_refused",
      };
    }
  }
  if (studio.booking_steps_v6_enabled === true && invitationAuth?.kind !== "authorized") {
    return { ok: false, code: "booking_steps_required", error: "This studio's booking process has changed. Open the studio's booking page to continue." };
  }

  const start = new Date(startsAtRaw);
  if (Number.isNaN(start.getTime())) {
    return { ok: false, error: "Invalid time." };
  }
  if (
    !isWithinPublicBookingHorizon(
      start,
      studio.timezone,
      studio.public_booking_horizon_months,
    )
  ) {
    return { ok: false, error: "That date is outside the booking window." };
  }

  if (start.getTime() <= Date.now()) {
    return {
      ok: false,
      error: "That time is no longer available. Please choose another time.",
      code: "slot_taken",
    };
  }

  const admin = createAdminClient();

  const ready = await loadPublicReadiness(admin, studio.id);
  if (!ready.bookable) {
    return { ok: false, error: UNAVAILABLE_PUBLIC_BOOKING_MESSAGE };
  }

  const { data: service } = await admin
    .from("services")
    .select("*")
    .eq("id", serviceId)
    .eq("studio_id", studio.id)
    .eq("active", true)
    .maybeSingle();
  if (!service) return { ok: false, error: "Service no longer available." };

  if (clientType === "new" && !isBookableByNewClient(service)) {
    return { ok: false, error: NEW_CLIENT_MUST_BOOK_CONSULTATION_ERROR };
  }

  const dateStr = localDateString(start, studio.timezone);
  try {
    const slots = await getAvailableSlots(
      admin,
      {
        id: studio.id,
        timezone: studio.timezone,
        default_appointment_duration_minutes:
          studio.default_appointment_duration_minutes,
        buffer_minutes: studio.buffer_minutes,
      },
      dateStr,
      service.default_duration_minutes,
    );
    const free = slots.some((s) => new Date(s.start).getTime() === start.getTime());
    if (!free) {
      return {
        ok: false,
        error: "That time is no longer available. Please choose another time.",
        code: "slot_taken",
      };
    }
  } catch (err) {
    if (!(err instanceof Error) || !err.message.startsWith("availability_read_failed:")) throw err;
    logInternalBookingError("public_booking_advisory_read_failed", { studioId: studio.id });
  }

  const end = new Date(start.getTime() + service.default_duration_minutes * 60_000);

  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail) {
    return { ok: false, error: "Enter a valid email address." };
  }

  // Security: a direct action call must prove the recipient before learning anything about a saved card.
  if (studio.booking_all_card_mode != null && invitationAuth?.kind === "authorized") {
    const { data, error } = await admin.rpc("resolve_waitlist_invitation_recipient_identity", {
      p_raw_token: invitationAuth.rawToken,
      p_raw_capability: invitationCapability,
    });
    const row = Array.isArray(data) && data.length === 1 ? data[0] : null;
    if (error || row?.result !== "resolved" || typeof row.email !== "string" || normalizeEmail(row.email) !== normalizedEmail) {
      return { ok: false, code: "invitation_refused", error: "Please reopen your invitation and verify your email." };
    }
  }

  const { data: existingClientRaw, error: lookupErr } = await readWithPreferredName((includePreferred) =>
    admin
      .from("clients")
      .select(`${preferredNameColumn(includePreferred)}id, name, email, phone, sms_consent_at, sms_opted_out_at, sms_opt_out_source`)
      .eq("studio_id", studio.id)
      .eq("normalized_email", normalizedEmail)
      .is("archived_at", null)
      .maybeSingle(),
  );
  const existingClient = existingClientRaw as {
    id: string;
    name: string;
    preferred_name?: string | null;
    email: string;
    phone: string | null;
    sms_consent_at: string | null;
    sms_opted_out_at: string | null;
    sms_opt_out_source?: string | null;
  } | null;
  if (lookupErr) {
    logInternalBookingError("public_booking_client_lookup_failed", {
      code: dbErrorCode(lookupErr),
      studioId: studio.id,
      emailFingerprint: hashFingerprint(normalizedEmail),
    });
    return { ok: false, error: PUBLIC_BOOKING_GENERIC_ERROR };
  }

  if (invitationAuth?.kind !== "authorized" && (existingClient || clientType === "existing")) {
    logInternalBookingError("public_booking_identity_unconfirmed", {
      studioId: studio.id,
      emailFingerprint: hashFingerprint(normalizedEmail),
    });
    return { ok: false, error: archivedClientCollisionError(studio.name) };
  }

  if (existingClient && !clientSelfService.portal) {
    return { ok: false, error: clientOnlineBookingDisabledMessage(studio.name) };
  }

  let consumedInvitationId: string | null = null;
  let redeemedEntryId: string | null = null;
  const invitedCommand =
    invitationAuth?.kind === "authorized" && waitlistBookingCommandEnabled()
      ? invitationAuth
      : null;
  if (studio.booking_all_card_mode != null && invitationAuth?.kind === "authorized") {
    if (!invitedCommand) return { ok: false, error: PUBLIC_BOOKING_GENERIC_ERROR };
    if (!existingClient || !await verifySavedBookingCard(studio.id, existingClient.id, studio.booking_all_card_mode)) {
      return { ok: false, code: "invitation_card_required", error: "Save or replace your card in the portal or contact the studio." };
    }
  }
  if (invitationAuth?.kind === "authorized" && !invitedCommand) {
    const redeemed = await consumeInvitationForBooking(
      invitationAuth,
      invitationCapability,
    );
    if (redeemed.kind !== "redeemed") {
      return {
        ok: false,
        error:
          "We couldn't confirm your invitation. Please reopen the link from your email and try again.",
        code: "invitation_refused",
      };
    }
    redeemedEntryId = redeemed.entryId;
    consumedInvitationId = invitationAuth.invitation.invitationId;
  }

  const invitationBookingIndeterminate = (code: string): PublicBookResult => {
    console.error(
      JSON.stringify({
        event: "waitlist_invitation_booking_outcome_indeterminate",
        studioId: studio.id,
        invitationId: consumedInvitationId,
        code,
        source: "public_booking",
        action: "verify_appointment_exists_before_manual_booking",
        timestamp: new Date().toISOString(),
      }),
    );
    return {
      ok: false,
      error:
        "Your invitation has been used, but we couldn't confirm whether the appointment " +
        "went through. Please don't try to book again -- contact the studio so they can check.",
      code: "invitation_booking_indeterminate",
    };
  };

  const invitationConsumedWithoutBooking = (code: string): PublicBookResult => {
    console.error(
      JSON.stringify({
        event: "waitlist_invitation_consumed_without_booking",
        studioId: studio.id,
        invitationId: consumedInvitationId,
        code,
        source: "public_booking",
        timestamp: new Date().toISOString(),
      }),
    );
    return {
      ok: false,
      error:
        "Your invitation has been used, but we couldn't finish the booking. " +
        "Please contact the studio to rebook -- reopening the invitation link won't work.",
      code: "invitation_consumed",
    };
  };

  // Security: the client row says yes to texts only for the words the client saw.
  const availability = smsConsent ? await readClientAvailability(admin, studio.id) : "closed";
  const smsTextSeen = availability === "ordinary"
    ? smsConsentTextSeen(formData.get(APPOINTMENT_SMS_CONSENT_VERSION_FIELD), await resolveStudioSmsName(admin, studio))
    : availability === "closed" ? null
    : matchingScopedText(availability, formData.get(APPOINTMENT_SMS_CONSENT_VERSION_FIELD), await confirmedPilotName(admin, studio.id));
  let resolvedClientId: string | null = null;
  const NO_CLIENT_RESOLVED = "__transport_failed__";
  let clientName: string;
  let clientPreferredName: string | null | undefined;
  let clientPhone: string | null;
  let clientSmsConsentAt: string | null = null;
  let clientSmsOptedOutAt: string | null = null;
  let clientSmsOptOutSource: string | null = null;
  let deferredConsentStamp: (() => Promise<void>) | null = null;

  if (clientType === "existing" && !existingClient) {
    if (consumedInvitationId) return invitationConsumedWithoutBooking("client_not_resolved");
    return { ok: false, error: EXISTING_CLIENT_NO_MATCH_ERROR };
  }
  if (existingClient) {
    resolvedClientId = existingClient.id;
    clientName = existingClient.name;
    clientPreferredName = existingClient.preferred_name ?? null;
    clientPhone = existingClient.phone;
    clientSmsConsentAt = existingClient.sms_consent_at ?? null;
    clientSmsOptedOutAt = existingClient.sms_opted_out_at ?? null;
    clientSmsOptOutSource = existingClient.sms_opt_out_source ?? null;

    const stampExistingClientConsent = async (): Promise<void> => {
      if (
        smsTextSeen &&
        clientSmsOptedOutAt == null &&
        clientSmsConsentAt == null
      ) {
        const submittedDigits = normalizePhoneForMatch(phone);
        const storedDigits = normalizePhoneForMatch(existingClient.phone);
        if (
          submittedDigits.length > 0 &&
          submittedDigits === storedDigits
        ) {
          if (invitedCommand && !await smsAvailabilityStillCurrent(admin, studio.id, smsTextSeen)) return;
          const stamp = await stampPublicBookingConsent(admin, existingClient.id, new Date().toISOString());
          if (stamp.result === "error") {
            logInternalBookingError("public_booking_sms_consent_update_failed", {
              code: stamp.code,
              studioId: studio.id,
              emailFingerprint: hashFingerprint(normalizedEmail),
            });
          } else {
            clientSmsConsentAt = stamp.smsConsentAt;
            clientSmsOptedOutAt = stamp.smsOptedOutAt;
          }
        }
      }
    };
    if (invitedCommand) deferredConsentStamp = stampExistingClientConsent;
    else await stampExistingClientConsent();
  } else {
    clientName = name;
    clientPhone = phone;
    clientSmsConsentAt = smsTextSeen ? new Date().toISOString() : null;
    clientSmsOptedOutAt = null;
  }

  let appOrigin: string;
  try {
    appOrigin = getRequiredAppOrigin();
  } catch (err) {
    const errorClass = err instanceof Error ? err.name : "unknown";
    logInternalBookingError("public_booking_app_origin_unresolved", {
      studioId: studio.id,
      errorClass,
    });
    if (consumedInvitationId) return invitationConsumedWithoutBooking("client_not_resolved");
    return { ok: false, error: PUBLIC_BOOKING_GENERIC_ERROR };
  }

  const appointmentToken = generateAppointmentToken();
  const commitArgs = {
    p_studio_id: studio.id,
    p_client_id: resolvedClientId,
    p_service_id: serviceId,
    p_starts_at: start.toISOString(),
    p_cancellation_token_hash: hashAppointmentToken(appointmentToken),
    p_notes: notes,
    p_referral_source: referralSource,
  };
  const atomicEntryId = redeemedEntryId;
  const { data: rpcRows, error: rpcErr } = invitedCommand
    ? await admin.rpc("redeem_and_book_waitlist_invitation", {
        p_raw_token: invitedCommand.rawToken,
        p_raw_capability: invitationCapability,
        p_studio_id: studio.id,
        p_client_id: resolvedClientId,
        p_client_name: clientName,
        p_client_email: email,
        p_client_phone: clientPhone,
        p_sms_consent_at: resolvedClientId ? null : clientSmsConsentAt,
        p_service_id: serviceId,
        p_starts_at: start.toISOString(),
        p_cancellation_token_hash: commitArgs.p_cancellation_token_hash,
        p_legacy_bridge_waitlist: newClientAdmissionLegacyBridgeWaitlist(studio.slug),
        p_notes: notes,
        p_referral_source: referralSource,
      })
    : clientType === "new"
    ? await admin.rpc("create_public_appointment_for_new_client", {
        ...commitArgs,
        p_client_name: clientName,
        p_client_email: email,
        p_client_phone: clientPhone,
        p_sms_consent_at: resolvedClientId ? null : clientSmsConsentAt,
        p_legacy_bridge_waitlist: newClientAdmissionLegacyBridgeWaitlist(studio.slug),
        p_entry_id: atomicEntryId,
      })
    : atomicEntryId
    ? await admin.rpc("create_waitlist_public_appointment", {
        ...commitArgs,
        p_entry_id: atomicEntryId,
      })
    : await admin.rpc("create_public_appointment", commitArgs);
  const commandRow = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
  const rawCommandResult = (commandRow?.result as string | undefined) ?? null;

  if (rpcErr?.code === "HB071") {
    return { ok: false, error: "A valid authorized card is required. Please contact the studio for help with this invitation." };
  }
  if (invitedCommand && rpcErr) {
    if (rpcErr.code === "PGRST202" || rpcErr.code === "42883") {
      console.error(
        JSON.stringify({
          event: "waitlist_booking_command_missing",
          studioId: studio.id,
          timestamp: new Date().toISOString(),
        }),
      );
      return {
        ok: false,
        error:
          "Booking from this invitation isn't available right now. Please contact the studio.",
      };
    }
    consumedInvitationId = invitedCommand.invitation.invitationId;
    let bookingState: string | null = null;
    let bookedStartsAt: string | null = null;
    try {
      const { data: st } = await admin.rpc("waitlist_invitation_booking_state", {
        p_raw_token: invitedCommand.rawToken,
      });
      const stRow = Array.isArray(st) ? st[0] : st;
      bookingState = typeof stRow?.state === "string" ? stRow.state : null;
      bookedStartsAt = typeof stRow?.starts_at === "string" ? stRow.starts_at : null;
    } catch {
      bookingState = null;
    }
    if (bookingState === "live") {
      return { ok: false, error: PUBLIC_BOOKING_GENERIC_ERROR };
    }
    if (bookingState === "booked" && bookedStartsAt) {
      return {
        ok: false,
        error: "Your appointment is booked.",
        code: "invitation_already_booked",
        startsAt: bookedStartsAt,
      };
    }
    if (bookingState !== "booked") {
      try {
        await admin.rpc("record_waitlist_invitation_followup", {
          p_raw_token: invitedCommand.rawToken,
          p_reason: "booking_outcome_unknown",
        });
      } catch {
      }
    }
    return invitationBookingIndeterminate("command_error");
  }
  if (
    invitedCommand &&
    rawCommandResult !== null &&
    (rawCommandResult.startsWith("redeem_") ||
      rawCommandResult === "invalid_token" ||
      rawCommandResult === "invalid_input")
  ) {
    return {
      ok: false,
      error:
        "We couldn't confirm your invitation. Please reopen the link from your email and try again.",
      code: "invitation_refused",
    };
  }

  if (rawCommandResult === "new_client_admission_refused") {
    if (consumedInvitationId) {
      return invitationConsumedWithoutBooking("admission_refused_at_commit");
    }
    return {
      ok: false,
      error: NEW_CLIENT_ADMISSION_CLOSED_REFUSAL,
      code: NEW_CLIENT_ADMISSION_REFUSAL_CODE,
    };
  }
  if (rawCommandResult === "archived_client_collision") {
    logInternalBookingError("public_booking_archived_client_collision", {
      studioId: studio.id,
      emailFingerprint: hashFingerprint(normalizedEmail),
      archivedClientCollision: true,
    });
    if (consumedInvitationId) {
      return invitationConsumedWithoutBooking("client_identity_collision");
    }
    return { ok: false, error: archivedClientCollisionError(studio.name) };
  }

  const committedClientId =
    (commandRow?.client_id as string | undefined) ?? resolvedClientId;
  if (!rpcErr && !committedClientId) {
    logInternalBookingError("public_booking_client_not_resolved", {
      studioId: studio.id,
      emailFingerprint: hashFingerprint(normalizedEmail),
      code: failureCode(null, rawCommandResult, "none"),
    });
    if (consumedInvitationId) {
      return invitationConsumedWithoutBooking("client_not_created");
    }
    return { ok: false, error: PUBLIC_BOOKING_GENERIC_ERROR };
  }
  const clientId = committedClientId ?? resolvedClientId ?? NO_CLIENT_RESOLVED;

  if (commandRow?.client_name !== undefined && commandRow?.client_name !== null) {
    if (commandRow.client_id !== undefined && commandRow.client_id !== resolvedClientId) clientPreferredName = undefined;
    clientName = commandRow.client_name as string;
  }
  if (commandRow?.client_phone !== undefined) {
    clientPhone = (commandRow.client_phone as string | null) ?? null;
  }
  if (commandRow?.client_sms_consent_at !== undefined) {
    clientSmsConsentAt = (commandRow.client_sms_consent_at as string | null) ?? null;
  }
  if (commandRow?.client_sms_opted_out_at !== undefined) {
    clientSmsOptedOutAt = (commandRow.client_sms_opted_out_at as string | null) ?? null;
    if (committedClientId !== existingClient?.id) clientSmsOptOutSource = null;
  }
  const normalized = atomicEntryId || invitedCommand
    ? normalizeWaitlistBookingResult(rawCommandResult)
    : null;
  const didCommit =
    normalized === null ? rawCommandResult === "created" : normalized.kind === "created";
  const commandResult =
    normalized === null ? rawCommandResult : normalized.kind === "created" ? "created" : normalized.code;
  const createdId =
    didCommit && commandRow?.appointment_id ? (commandRow.appointment_id as string) : null;
  const createdAtIso = (commandRow?.created_at as string | undefined) ?? null;

  if (consumedInvitationId && (rpcErr || !createdId)) {
    if (rpcErr) return invitationBookingIndeterminate("command_error");
    return invitationConsumedWithoutBooking(commandResult ?? "no_result");
  }

  if (!rpcErr && commandResult && !didCommit) {
    const SLOT_TAKEN_CODES = new Set([
      "time_unavailable",
      "outside_availability",
      "studio_closed",
      "invalid_time",
      "not_a_public_slot",
    ]);
    if (SLOT_TAKEN_CODES.has(commandResult)) {
      console.error(
        JSON.stringify({
          event: "booking_slot_rejected",
          studioId: studio.id,
          code: commandResult,
          source: "public_booking",
          timestamp: new Date().toISOString(),
        }),
      );
      return {
        ok: false,
        error: "That time is no longer available. Please choose another time.",
        code: "slot_taken",
      };
    }
    if (commandResult === "outside_horizon") {
      return { ok: false, error: "That date is outside the booking window." };
    }
    if (commandResult === "public_booking_unavailable") {
      return { ok: false, error: UNAVAILABLE_PUBLIC_BOOKING_MESSAGE };
    }
    if (commandResult === "invalid_service") {
      return { ok: false, error: "Service no longer available." };
    }
    logInternalBookingError("public_booking_command_refused", {
      code: failureCode(null, commandResult),
      studioId: studio.id,
      emailFingerprint: hashFingerprint(normalizedEmail),
    });
    return { ok: false, error: PUBLIC_BOOKING_GENERIC_ERROR };
  }

  if (rpcErr || !createdId) {
    if (rpcErr?.code === "23P01" || rpcErr?.code === "HB001") {
      console.error(
        JSON.stringify({
          event: "booking_slot_collision",
          studioId: studio.id,
          startsAt: start.toISOString(),
          endsAt: end.toISOString(),
          source: "public_booking",
          timestamp: new Date().toISOString(),
        }),
      );
      return {
        ok: false,
        error: "That time is no longer available. Please choose another time.",
        code: "slot_taken",
      };
    }
    logInternalBookingError("public_booking_insert_failed", {
      code: dbErrorCode(rpcErr),
      studioId: studio.id,
      emailFingerprint: hashFingerprint(normalizedEmail),
    });
    return { ok: false, error: PUBLIC_BOOKING_GENERIC_ERROR };
  }

  if (deferredConsentStamp && existingClient && committedClientId === existingClient.id) {
    await deferredConsentStamp();
  }

  const created = {
    id: createdId,
    starts_at: commandRow?.starts_at as string,
    ends_at: commandRow?.ends_at as string,
    duration_minutes: commandRow?.duration_minutes as number,
    created_at: createdAtIso as string,
  } as unknown as import("@/lib/types/database").Appointment;

  const evidenceAppointmentId = createdId;
  const evidenceStudioId = studio.id;
  const postCommit = async <T,>(
    event: string,
    fallback: T,
    fn: () => Promise<T> | T,
  ): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : "unknown";
      logInternalBookingError(event, {
        appointmentId: evidenceAppointmentId,
        studioId: evidenceStudioId,
        errorClass,
      });
      return fallback;
    }
  };


  const assignedPractitionerId =
    (commandRow?.practitioner_id as string | null | undefined) ?? null;
  type AssignedPractitioner = {
    id: string;
    display_name: string | null;
    email: string | null;
  };
  const assignedPractitioner: AssignedPractitioner | null = assignedPractitionerId
    ? await postCommit<AssignedPractitioner | null>(
        "public_booking_practitioner_lookup_threw",
        null,
        async () => {
          const { data: pr, error: prErr } = await admin
            .from("practitioners")
            .select("id, display_name, email")
            .eq("id", assignedPractitionerId)
            .eq("studio_id", studio.id)
            .maybeSingle();
          if (prErr || !pr) {
            logInternalBookingError("public_booking_practitioner_lookup_failed", {
              code: dbErrorCode(prErr),
              studioId: studio.id,
            });
            return null;
          }
          return pr;
        },
      )
    : null;
  const practitionerDisplayName =
    clientFacingPractitionerName(assignedPractitioner) ?? studio.name;

  const notificationName =
    clientPreferredName === undefined
      ? await loadCommunicationName(admin, studio.id, clientId, clientName)
      : notificationClientName({ name: clientName, preferred_name: clientPreferredName });
  await postCommit("public_booking_practitioner_notification_threw", undefined, () => {
    const bookedText = buildBookedText({
      clientName: notificationName,
      serviceName: service.name,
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
      clientId: clientId,
      href: `/calendar/${createdId}`,
    });
  });

  void (async () => {
    try {
      const { error: consentErr } = await admin
        .from("booking_tracking_consents")
        .insert(
          buildBookingMarketingConsentRow({
            studioId: studio.id,
            appointmentId: createdId,
            clientId,
            consent: marketingConsent,
          }),
        );
      if (consentErr) {
        logInternalBookingError("public_booking_marketing_consent_insert_failed", {
          code: dbErrorCode(consentErr),
          studioId: studio.id,
        });
      }
    } catch {
    }
  })();


  void dispatchBookingConversion({
    studioId: studio.id,
    appointmentId: createdId,
    eventTimeUnixSeconds: Math.floor(
      new Date(createdAtIso as string).getTime() / 1000,
    ),
    consentGranted: marketingConsent,
    email: normalizedEmail,
    eventSourceUrl: `${appOrigin}/book/${slug}`,
  });
  const cancellationUrl = `${appOrigin}/cancel/${appointmentToken}`;
  const rescheduleUrl = `${appOrigin}/reschedule/${appointmentToken}`;
  const manageUrl = `${appOrigin}/manage/${appointmentToken}`;

  const intake = await postCommit<{ id: string; url: string } | null>(
    "public_booking_intake_threw",
    null,
    () =>
      ensureIntakeForClient({
        studioId: studio.id,
        clientId,
        appOrigin,
      }),
  );

  const confirmationNotice = clientNotice(admin, {
    studioId: studio.id, subjectId: createdId, clientId, startsAt: created.starts_at,
    purpose: "appointment_confirmation",
  });
  let confirmationEmailStatus: ConfirmationEmailStatus = "disabled";
  if (studio.send_confirmation_emails) {
    const treatmentTimeLine = studio.show_treatment_time_to_clients
      ? await postCommit<string | null>(
          "public_booking_treatment_time_threw",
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
      "public_booking_confirmation_email_threw",
      { ok: false, error: "confirmation sender threw", retryable: false },
      () =>
        sendBookingConfirmationToClient({
          nameReader: admin,
          clientNotice: confirmationNotice,
          appointment: created,
          service,
          studio,
          practitionerDisplayName,
          clientName,
          clientEmail: email,
          cancellationUrl,
          rescheduleUrl,
          intakeUrl: intake?.url ?? null,
          treatmentTimeLine,
          appBaseUrl: appOrigin,
        }),
    );
    confirmationEmailStatus = result.ok ? "sent" : "failed";
    await postCommit("public_booking_email_attempt_write_threw", undefined, () =>
      recordEmailAttempt(admin, createdId, "confirmation", result.ok),
    );
    if (!result.ok) {
      await postCommit("public_booking_email_failure_log_threw", undefined, () =>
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

  let smsConsentSaved = false;
  if (smsConsent && !smsTextSeen) {
    logInternalBookingError("public_booking_sms_consent_version_mismatch", { studioId: studio.id });
  }
  if (
    smsTextSeen &&
    committedClientId &&
    clientSmsConsentAt &&
    normalizePhoneForMatch(phone).length > 0 &&
    normalizePhoneForMatch(phone) === normalizePhoneForMatch(clientPhone)
  ) {
    const consentClientId = committedClientId;
    smsConsentSaved = await postCommit("public_booking_sms_consent_ledger_threw", false, async () => {
      if (!await smsAvailabilityStillCurrent(admin, studio.id, smsTextSeen)) return false;
      const purposes = consentPurposes(smsTextSeen.version);
      if (!purposes.length) return false;
      const recorded = await recordSmsConsent(admin, {
        studioId: studio.id,
        clientId: consentClientId,
        agreedPhone: normalizePhoneForSms(phone) ?? "",
        purposes,
        wordingText: smsConsentWording(smsTextSeen),
        wordingVersion: smsTextSeen.version,
        source: "public_booking",
      });
      // Constraint: before 0409 is applied the stamped client row is the consent record, as today.
      if (!recorded.ok && recorded.notApplied) return !smsTextSeen.availability;
      if (!recorded.ok) {
        logInternalBookingError("public_booking_sms_consent_ledger_failed", {
          code: recorded.code,
          studioId: studio.id,
          emailFingerprint: hashFingerprint(normalizedEmail),
        });
        return false;
      }
      return smsTextSeen.availability ? recorded.rows === purposes.length : recorded.rows > 0;
    });
  }
  const smsResult = await postCommit("public_booking_confirmation_sms_threw", undefined, () =>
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
        sms_opt_out_source: clientSmsOptOutSource,
      },
      intakeUrl: intake?.url ?? null,
      manageUrl,
    }),
  );
  if (await confirmationNotice.recover(() => confirmationRecoveryProof(smsResult, clientPhone))) {
    confirmationEmailStatus = "sent";
  }
  if (
    assignedPractitioner?.email &&
    studio.notify_practitioner_on_new_booking !== false
  ) {
    await postCommit("public_booking_practitioner_email_threw", undefined, () =>
      sendBookingNotificationToPractitioner({
      nameReader: admin,
        appointment: created,
        service,
        studio,
        practitionerName:
          assignedPractitioner.display_name?.trim() ||
          assignedPractitioner.email ||
          "Practitioner",
        practitionerEmail: assignedPractitioner.email as string,
        clientName,
        clientEmail: email,
        clientPhone,
        notes,
        appointmentUrl: `${appOrigin}/calendar/${createdId}`,
        referralSourceLabel: referralSourceLabel(referralSource),
      }),
    );
  }

  await postCommit("public_booking_revalidate_threw", undefined, () => {
    revalidatePath("/calendar");
    revalidatePath("/calendar/upcoming");
  });

  return {
    ok: true,
    appointmentId: createdId,
    manageUrl: clientManagePageAllowed(clientSelfService) ? manageUrl : null,
    confirmationEmailStatus,
    smsConsentNotSaved:
      smsConsent && !smsConsentSaved &&
      (await postCommit("public_booking_sms_consent_line_threw", false, async () => (await studioTextingName(admin, studio)) !== null)),
    selfService: {
      cancellation: clientSelfService.cancellation,
      reschedule: clientSelfService.reschedule,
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

async function loadPublicReadiness(
  admin: ReturnType<typeof createAdminClient>,
  studioId: string,
): Promise<{ bookable: boolean }> {
  const [{ count: activeServicesCount }, { data: availabilityRows }] =
    await Promise.all([
      admin
        .from("services")
        .select("id", { count: "exact", head: true })
        .eq("studio_id", studioId)
        .eq("active", true),
      admin
        .from("studio_availability_default")
        .select("is_open,open_time,close_time")
        .eq("studio_id", studioId)
        .eq("is_open", true),
    ]);
  const openAvailabilityDaysCount = (availabilityRows ?? []).filter(
    (d) =>
      d.is_open === true &&
      typeof d.open_time === "string" &&
      typeof d.close_time === "string",
  ).length;
  return {
    bookable: isPubliclyBookable({
      activeServicesCount: activeServicesCount ?? 0,
      openAvailabilityDaysCount,
    }),
  };
}
