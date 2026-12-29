"use server";

import { stableUuidV8 } from "@/lib/db/stable-uuid";
import { getNewClientAdmissionMode, newClientMayBook } from "@/lib/booking/new-client-admission";
import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getStudioBySlug } from "@/lib/booking/queries";
import { studioManagesAppointments } from "@/lib/booking/client-self-service-policy";
import { isBookableByNewClient } from "@/lib/booking/consultation";
import { horizonRangeInStudioTz } from "@/lib/booking/horizon";
import { addDays, utcInstantFromLocal } from "@/lib/booking/tz";
import { anyAvailableUnionServiceId, loadPublicSlotsByDate } from "@/lib/booking/public-slot-range";
import { otherClientsHoldReservations } from "@/lib/booking/holds";
import { limitPublicBooking, limitPublicSlots, RATE_LIMIT_MESSAGE } from "@/lib/rate-limit/public";
import { hashFingerprint } from "@/lib/portal/tokens";
import { recordConsentSignature } from "@/lib/consent/sign-consent-form";
import { dbErrorCode } from "@/lib/logging/error-class";
import { loadFirstVisitSetup } from "@/lib/booking/first-visit-setup";
import { formsToSign, parseFirstVisitRequest } from "@/lib/booking/first-visit-request";
import {
  getFirstVisitCapability,
  newFirstVisitSessionToken,
  readFirstVisitCookieHash,
  setFirstVisitCookie,
} from "@/lib/booking/first-visit-capability";
import type { Slot } from "@/lib/booking/slots";

const UNAVAILABLE = "Online booking is not available here right now.";
const GENERIC = "We couldn't reserve that time. Please try again.";
const SLOT_TAKEN = "That time was just taken. Please choose another.";
const NO_CLIENT = "00000000-0000-0000-0000-000000000000";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SLOT_REFUSALS = new Set(["time_unavailable", "outside_availability", "studio_closed", "invalid_time", "not_a_public_slot", "slot_held", "no_practitioner_available"]);

export type FirstVisitPractitioner = { id: string; name: string };
export type FirstVisitDays = { ok: true; days: { date: string; slots: Slot[] }[] } | { ok: false; error: string };
export type StartFirstVisitResult =
  | { ok: true; holdId: string; startsAt: string; expiresAt: string; intakeNext: boolean }
  | { ok: false; error: string; code?: "slot_taken" | "forms_changed" };

function log(event: string, detail: Record<string, unknown> = {}) {
  console.error(JSON.stringify({ event, ...detail, timestamp: new Date().toISOString() }));
}

function clientIp(h: Headers): string | null {
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || h.get("x-real-ip")?.trim() || null;
}

async function firstVisitStudio(slug: string) {
  const studio = await getStudioBySlug(slug);
  // Constraint: a studio that manages appointments itself takes no online first visits.
  if (!studio || studio.booking_steps_v6_enabled !== true || studioManagesAppointments(studio)) return null;
  return studio;
}

async function newClientService(studioId: string, serviceId: string) {
  if (!UUID_RE.test(serviceId)) return null;
  const { data, error } = await createAdminClient()
    .from("services")
    .select("id, name, modality, active, default_duration_minutes")
    .eq("id", serviceId)
    .eq("studio_id", studioId)
    .maybeSingle();
  if (error) {
    log("first_visit_service_read_failed", { code: dbErrorCode(error) });
    return null;
  }
  return data && isBookableByNewClient(data) ? data : null;
}

async function practitionerOptions(studioId: string, serviceId: string): Promise<FirstVisitPractitioner[] | null> {
  const { data, error } = await createAdminClient().rpc("public_booking_practitioner_options_for_service", {
    p_studio_id: studioId,
    p_service_id: serviceId,
  });
  if (error) {
    log("first_visit_practitioners_read_failed", { code: dbErrorCode(error) });
    return null;
  }
  return ((data ?? []) as { practitioner_id: string; public_name: string }[]).map((r) => ({ id: r.practitioner_id, name: r.public_name }));
}

export async function firstVisitPractitionersAction(params: { slug: string; serviceId: string }): Promise<
  { ok: true; practitioners: FirstVisitPractitioner[] } | { ok: false; error: string }
> {
  const gate = await limitPublicSlots({ headers: await headers(), slug: params.slug });
  if (!gate.allowed) return { ok: false, error: RATE_LIMIT_MESSAGE };
  const studio = await firstVisitStudio(params.slug);
  if (!studio) return { ok: false, error: UNAVAILABLE };
  if (!(await newClientService(studio.id, params.serviceId))) return { ok: false, error: "Service not found." };
  const practitioners = await practitionerOptions(studio.id, params.serviceId);
  return practitioners ? { ok: true, practitioners } : { ok: false, error: UNAVAILABLE };
}

export async function firstVisitSlotsAction(params: {
  slug: string;
  serviceId: string;
  practitionerId: string | null;
  from: string;
  days: number;
}): Promise<FirstVisitDays> {
  const gate = await limitPublicSlots({ headers: await headers(), slug: params.slug });
  if (!gate.allowed) return { ok: false, error: RATE_LIMIT_MESSAGE };
  if (!DATE_RE.test(params.from) || addDays(params.from, 0) !== params.from) return { ok: false, error: "Choose a valid date." };
  if (!Number.isInteger(params.days) || params.days < 1 || params.days > 42) return { ok: false, error: "Choose a valid date." };
  const studio = await firstVisitStudio(params.slug);
  if (!studio) return { ok: false, error: UNAVAILABLE };
  const service = await newClientService(studio.id, params.serviceId);
  if (!service) return { ok: false, error: "Service not found." };
  if (params.practitionerId) {
    const options = await practitionerOptions(studio.id, service.id);
    if (!options?.some((p) => p.id === params.practitionerId)) return { ok: false, error: "Choose a practitioner again." };
  }

  const horizon = horizonRangeInStudioTz(studio.timezone, studio.public_booking_horizon_months);
  const dates = Array.from({ length: params.days }, (_, i) => addDays(params.from, i))
    .filter((d) => d >= horizon.minDateStr && d <= horizon.maxDateStr);
  if (dates.length === 0) return { ok: true, days: [] };

  const admin = createAdminClient();
  const capability = await getFirstVisitCapability();
  const buffer = Math.max(0, studio.buffer_minutes ?? 0);
  const busy = await otherClientsHoldReservations(admin, {
    studioId: studio.id,
    viewerClientId: capability?.studioId === studio.id ? capability.clientId : NO_CLIENT,
    fromIso: new Date(utcInstantFromLocal(dates[0]!, "00:00", studio.timezone).getTime() - (24 * 60 + buffer) * 60_000).toISOString(),
    toIso: new Date(utcInstantFromLocal(dates.at(-1)!, "00:00", studio.timezone).getTime() + 36 * 3600 * 1000).toISOString(),
    bufferMinutes: buffer,
    practitionerId: studio.practitioner_capacity_enabled === true ? params.practitionerId ?? null : null,
  });
  if (!busy.ok) return { ok: false, error: UNAVAILABLE };
  const range = await loadPublicSlotsByDate(
    admin,
    {
      studioId: studio.id,
      timezone: studio.timezone,
      publicBookingHorizonMonths: studio.public_booking_horizon_months,
      bufferMinutes: studio.buffer_minutes,
      serviceDurationMinutes: service.default_duration_minutes,
      practitionerCapacityEnabled: studio.practitioner_capacity_enabled === true,
      practitionerId: params.practitionerId,
      anyAvailableServiceId: anyAvailableUnionServiceId(studio, service.id),
    },
    dates,
    new Date(),
    { blockingHolds: busy.rows },
  );
  if (!range.ok) return { ok: false, error: UNAVAILABLE };
  return { ok: true, days: range.scanned.map((date) => ({ date, slots: range.byDate.find((d) => d.date === date)?.slots ?? [] })) };
}

// Security: identity is always a new isolated client; a typed email never selects or reveals an existing one.
export async function startFirstVisitBookingAction(formData: FormData): Promise<StartFirstVisitResult> {
  const parsed = parseFirstVisitRequest(formData);
  if (!parsed.ok) return parsed;
  const request = parsed.request;
  const hdrs = await headers();
  const gate = await limitPublicBooking({ headers: hdrs, slug: request.slug, email: request.email });
  if (!gate.allowed) return { ok: false, error: RATE_LIMIT_MESSAGE };

  const studio = await firstVisitStudio(request.slug);
  if (!studio) return { ok: false, error: UNAVAILABLE };
  // Security: Invitation redemption is a separate, token-bound operation.
  if (!newClientMayBook(await getNewClientAdmissionMode(studio))) return { ok: false, error: UNAVAILABLE };
  const service = await newClientService(studio.id, request.serviceId);
  if (!service) return { ok: false, error: "That service isn't available for a first visit." };
  if (request.practitionerId) {
    const options = await practitionerOptions(studio.id, service.id);
    if (!options?.some((p) => p.id === request.practitionerId)) return { ok: false, error: "Choose a practitioner again." };
  }
  const setup = await loadFirstVisitSetup(studio.id);
  if (!setup) return { ok: false, error: GENERIC };
  if (setup.policyText && !request.policyAccepted) {
    return { ok: false, error: "Please accept the studio's booking policy." };
  }
  const signing = formsToSign(formData, setup, request);
  if (!signing.ok) return { ...signing, code: "forms_changed" };

  const token = newFirstVisitSessionToken();
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("start_first_visit_booking", {
    p_studio_id: studio.id,
    p_service_id: service.id,
    p_practitioner_id: request.practitionerId,
    p_starts_at: request.startsAt,
    p_name: request.name,
    p_email: request.email,
    p_phone: request.phone,
    p_session_token_hash: token.hash,
    p_session_expires_at: token.expiresAt.toISOString(),
    p_previous_session_token_hash: await readFirstVisitCookieHash(),
  });
  const row = (Array.isArray(data) ? data[0] : data) as
    | { result: string; client_id: string | null; hold_id: string | null; starts_at: string | null; expires_at: string | null }
    | null;
  if (error || !row) {
    log("first_visit_start_failed", { code: dbErrorCode(error) });
    return { ok: false, error: GENERIC };
  }
  if (row.result !== "created" && row.result !== "reused") {
    if (SLOT_REFUSALS.has(row.result)) return { ok: false, error: SLOT_TAKEN, code: "slot_taken" };
    if (row.result === "new_client_admission_refused" || row.result === "not_enabled") return { ok: false, error: UNAVAILABLE };
    if (row.result === "invalid_details") return { ok: false, error: "Please check your details and try again." };
    log("first_visit_start_refused", { code: row.result });
    return { ok: false, error: GENERIC };
  }
  if (!row.client_id || !row.hold_id || !row.starts_at || !row.expires_at) return { ok: false, error: GENERIC };
  await setFirstVisitCookie(token.raw, token.expiresAt);

  for (const template of signing.forms) {
    const signed = await recordConsentSignature({
      signatureId: stableUuidV8("booking-consent", studio.id, row.client_id, row.hold_id, template.id, template.templateHash),
      admin,
      identity: { studioId: studio.id, clientId: row.client_id },
      interaction: {
        templateId: template.id,
        typedName: request.signatureName,
        agreed: true,
        response: null,
        renderedTemplateHash: template.templateHash,
        renderedFormType: template.form_type,
      },
      ipHash: hashFingerprint(clientIp(hdrs)),
      userAgentHash: hashFingerprint(hdrs.get("user-agent")),
    });
    if (!signed.ok) return { ok: false, error: signed.error };
  }

  return {
    ok: true,
    holdId: row.hold_id,
    startsAt: row.starts_at,
    expiresAt: row.expires_at,
    intakeNext: setup.intakePolicy === "before_confirmation",
  };
}
