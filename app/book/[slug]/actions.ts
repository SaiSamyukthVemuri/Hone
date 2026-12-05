"use server";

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
import {
  PRACTITIONER_CHOICE_REFUSALS,
  PRACTITIONER_UNAVAILABLE_MESSAGE,
  loadPractitionerChoices,
  parseChosenPractitionerId,
} from "@/lib/booking/practitioner-choice";
import { throwIfSlotReadFaulted } from "@/lib/booking/e2e-slot-read-fault";
import { getPublicSlots, publicRangeContext } from "@/lib/booking/public-slots";
import { loadActiveOwners, newBookingEmailRecipients, type StaffRecipient } from "@/lib/booking/new-booking-recipients";
import { countOpenWeeklyDays, readOpenStudioWideWeeklyDays } from "@/lib/booking/public-readiness";
import {
  filterFutureSlots,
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
import { stampPublicBookingConsent } from "@/lib/booking/public-consent-stamp";
import { normalizePhoneForMatch } from "@/lib/sms/twilio";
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
import { captureServerEvent } from "@/lib/analytics/server";
// PR #261: salted SHA-256 fingerprint helper reused for public booking
// error logs so a raw client email never lands in server logs while
// repeated failures stay correlatable. Same helper + salt the portal
// magic-link logs already use (app/portal/login/actions.ts), so the
// same email yields the same fingerprint across surfaces.
import { hashFingerprint } from "@/lib/portal/tokens";
import { dbErrorCode, failureCode } from "@/lib/logging/error-class";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Generic public booking error. Returned for all non-success outcomes
// where the underlying error originated from the database, an internal
// dependency, or any condition that an unauthenticated public caller
// has no business probing. Use raw error strings only for caller-input
// validation (e.g. missing email).
const PUBLIC_BOOKING_GENERIC_ERROR =
  "We couldn't complete your booking. Please try again or contact the studio.";

// Returned when an unauthenticated public booking attempts to use an
// email address that is owned by a client the studio has archived
// (migration 0050 + PR #113). We deliberately do NOT reveal that an
// archived client exists or invite the booker to retry with different
// details that would unmask the archive: that would re-introduce a
// soft enumeration channel. The wording matches the spec and stays
// generic. studio.name is interpolated at call time.
function archivedClientCollisionError(studioName: string): string {
  return `We couldn't complete this booking with those details. Please contact ${studioName} or use a different email.`;
}

// Returned when an unauthenticated public booking with
// client_type=existing cannot find an ACTIVE client by normalized
// email in the studio. Same message regardless of whether the email
// is unknown OR belongs to an archived client; the archived path
// naturally falls through to "no active match" because the lookup
// already filters archived_at IS NULL. Keeping a single generic
// string preserves the no-enumeration guarantee.
const EXISTING_CLIENT_NO_MATCH_ERROR =
  "We couldn't match this as an existing client. Please book a consultation as a new client or contact the studio.";

// Returned when client_type=new attempts to book a service that is
// not a consultation. Explicit phrasing so the visitor understands
// the constraint without exposing any record state.
const NEW_CLIENT_MUST_BOOK_CONSULTATION_ERROR =
  "New clients must book a consultation first.";

// Returned when client_type is missing, unknown, or otherwise not in
// the {new, existing} set. The new UI always sends one of those two;
// any other value should be treated as a stale/forged request and get
// the same generic error a missing field would produce. A no-
// consultation-service condition is surfaced at the UI layer instead
// of here because the existing isBookableByNewClient guard below
// already rejects any forged new-client submit that picked a
// non-consultation service id, which is the only way a no-
// consultation studio could reach this action with client_type=new.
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

// Match the public.clients.normalized_email generated column rule from
// migration 0032: lower(trim(email)), and treat blanks as null.
function normalizeEmail(raw: string): string | null {
  const norm = raw.trim().toLowerCase();
  return norm.length === 0 ? null : norm;
}

export async function fetchPublicSlotsAction(params: {
  slug: string;
  serviceId: string;
  date: string;
  // HON-48. A chosen practitioner, or absent for No preference.
  practitionerId?: string | null;
}): Promise<{ ok: true; slots: Slot[] } | { ok: false; error: string }> {
  // Rate limit (v1) before any DB read or the heavy getAvailableSlots call.
  // Generous per (IP, slug). Fails open when Upstash is unconfigured or down.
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

  // Self-serve publish soft-gate: refuse slot probes for studios that
  // aren't publicly bookable yet (no active services OR no open
  // availability day). Identical sanitized message regardless of which
  // piece is missing, never disclose internal setup state to a public
  // caller. Public page renders the same copy in app/book/[slug]/page.tsx.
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
    // P0 (Blocker 5): public booking surfaces never return raw
    // Postgres error text. Log internally and surface the
    // sanitized generic constant.
    // PR #261: keep the sqlstate code (non-PII ops signal) + studioId
    // for correlation; drop the raw Postgres message (can echo
    // submitted values on a public surface).
    logInternalBookingError("public_slots_service_lookup_failed", {
      code: dbErrorCode(error),
      studioId: studio.id,
    });
    return { ok: false, error: PUBLIC_BOOKING_GENERIC_ERROR };
  }
  if (!service) return { ok: false, error: "Service not found." };

  // HON-48. A named practitioner must be one the database would offer for this
  // service; anything else is refused before a slot is read for it.
  const chosen = parseChosenPractitionerId(params.practitionerId);
  if (!chosen.ok) return { ok: false, error: PRACTITIONER_UNAVAILABLE_MESSAGE };
  if (chosen.id) {
    const offered = await loadPractitionerChoices(admin, studio.id, params.serviceId);
    if (!offered.some((o) => o.id === chosen.id)) {
      return { ok: false, error: PRACTITIONER_UNAVAILABLE_MESSAGE };
    }
  }

  // Discovery has a structured retryable refusal, never fabricated availability.
  try {
    throwIfSlotReadFaulted(params.slug);
    // HON-48: the one public description of the studio and the choice
    // (lib/booking/public-slots.ts), shared with "Next available" and the
    // advisory recheck before submit.
    const slots = await getPublicSlots(
      admin,
      studio,
      params.date,
      { id: params.serviceId, default_duration_minutes: service.default_duration_minutes },
      chosen.id,
    );
    // Public-only past-time guard: never offer a slot whose start instant is
    // already in the past (today's earlier hours). Shared helper in
    // lib/booking/slots.ts so public booking + public reschedule cannot
    // drift apart (PR #149). No lead-time buffer here.
    // The shared getAvailableSlots() is untouched, so the internal calendar
    // quick-book drawer (app/(app)/calendar/actions.ts) is unaffected.
    return { ok: true, slots: filterFutureSlots(slots) };
  } catch (err) {
    if (!(err instanceof Error) || !err.message.startsWith("availability_read_failed:")) throw err;
    logInternalBookingError("public_slots_availability_read_failed", { studioId: studio.id });
    return { ok: false, error: PUBLIC_BOOKING_GENERIC_ERROR };
  }
}

// ---------------------------------------------------------------------------
// fetchNextAvailableDateAction
// ---------------------------------------------------------------------------
// Server-side "Next available" lookup for the public booking page. Walks
// forward from `fromDate` (inclusive, clamped to today) through the studio's
// public booking horizon and returns the first date that has at least one
// future-instant slot for the requested service.
//
// Why server-side: avoids 90 sequential client roundtrips for a 3-month
// horizon. One client call -> one server action -> ONE bulk read.
//
// BOOK-NEXT-FAST-01 — WHAT THIS USED TO DO, AND WHY IT HAD TO STOP.
//
// The previous implementation walked the horizon one day at a time, awaiting
// `getAvailableSlots` per date. That call is a DAY LOADER: for the public
// (capacity-off) path it issues a blockout read, an availability-override read,
// a weekday-default read and a reservation read, each awaited in turn. So the
// cost was not "N cheap queries" as the note here used to claim — it was
// roughly 4N queries in 4N SERIAL round trips. At the 12-month horizon a studio
// can configure, a "no availability anywhere" answer cost ~1,500 sequential
// reads, and the person who pressed "Next available" waited for all of them.
// This is F-SCALE-002.
//
// Parallelising those calls was considered and rejected: it converts a latency
// problem into a connection-pool problem and leaves the database doing the same
// ~1,500 reads. The work itself has to become bounded, not merely concurrent.
//
// Algorithm now: name the candidate dates (max(fromDate, today) through the
// studio's horizon), then hand the whole range to `loadPublicSlotsByDate`,
// which reads every input ONCE and evaluates each date in memory through the
// same `buildDaySlots` the single-date path uses. The earliest group it returns
// IS the answer, because that helper omits dates with no offerable slot.
//
// Cost is now FLAT IN THE HORIZON: two query waves over four queries, plus one
// extra reservation page per 1,000 overlapping reservations. A 12-month scan
// issues the same waves as a 7-day one.
//
// ONE AUTHORITY PASS, ONE DATA PASS. The sibling entry point
// `fetchPublicSlotsForDates` does its own studio/readiness/service validation,
// which this action has already done — it cannot name a date without first
// knowing the studio's timezone and horizon. Calling that wrapper would have
// re-read the studio, re-run readiness, re-read the service and re-read
// `studio_availability_default`. It calls the lower-level pass instead.
//
// A READ FAILURE IS NO LONGER SILENCE. `getAvailableSlots` discards each
// query's `error`, so a failed read used to become an empty day, the scan
// continued, and the horizon was reported exhausted — "we could not read"
// rendered as "nothing is open", on the surface where that lie costs a booking.
// The range loader propagates the failure and this action now returns an error.
//
// Boundaries preserved: same rate limiter as fetchPublicSlotsAction; same
// soft-gate (loadPublicReadiness); same past-time filter; same response
// contract; no booking engine / conflict logic changes.
// ---------------------------------------------------------------------------

// Belt-and-braces cap on the next-available scan. Derived from the largest
// configurable horizon (12 months = 372 days) plus a small margin, so the scan
// always reaches the full horizon a studio can configure and never truncates.
const MAX_NEXT_AVAILABLE_SCAN_DAYS = maxPublicBookingHorizonDays() + 14;

export async function fetchNextAvailableDateAction(params: {
  slug: string;
  serviceId: string;
  fromDate: string;
  // HON-48. A chosen practitioner, or absent for No preference. Same rule as
  // fetchPublicSlotsAction: refused unless the database offers it.
  practitionerId?: string | null;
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

  // Soft-gate: same predicate the page + other actions use.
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
    // PR #261: sqlstate code + studioId only; drop raw DB message.
    logInternalBookingError("public_next_available_service_lookup_failed", {
      code: dbErrorCode(svcErr),
      studioId: studio.id,
    });
    return { ok: false, error: PUBLIC_BOOKING_GENERIC_ERROR };
  }
  if (!service) return { ok: false, error: "Service not found." };

  // HON-48 (Codex P2). The search must be the chosen practitioner's, or a
  // visitor is sent to a day that practitioner has no time on.
  const chosen = parseChosenPractitionerId(params.practitionerId);
  if (!chosen.ok) return { ok: false, error: PRACTITIONER_UNAVAILABLE_MESSAGE };
  if (chosen.id) {
    const offered = await loadPractitionerChoices(admin, studio.id, params.serviceId);
    if (!offered.some((o) => o.id === chosen.id)) {
      return { ok: false, error: PRACTITIONER_UNAVAILABLE_MESSAGE };
    }
  }

  const today = todayInTz(studio.timezone);
  const horizon = horizonRangeInStudioTz(
    studio.timezone,
    studio.public_booking_horizon_months,
  );

  // Start at max(fromDate, today). A past fromDate (e.g. from a stale
  // client) would otherwise scan dates that fetchPublicSlotsAction
  // already rejects via the horizon check.
  const startDate =
    params.fromDate < today ? today : params.fromDate;
  if (startDate > horizon.maxDateStr) {
    return { ok: true, date: null };
  }

  // The candidate dates, named up front. This is a string list, not a query
  // plan: every one of them is answered by the single bulk pass below.
  //
  // MAX_NEXT_AVAILABLE_SCAN_DAYS survives as a LOOP GUARD, not as a cost
  // control. It no longer bounds database work — the bulk pass does that — but
  // a date-arithmetic bug that failed to advance the cursor would otherwise
  // build an unbounded array, so the guard stays.
  const dates: string[] = [];
  let cursor = startDate;
  while (cursor <= horizon.maxDateStr && dates.length < MAX_NEXT_AVAILABLE_SCAN_DAYS) {
    dates.push(cursor);
    cursor = addDays(cursor, 1);
  }

  // Capture `now` ONCE for the whole range so every date's future-filter uses a
  // single clock reading, exactly as the day-by-day version did across its
  // iterations (shared helper in lib/booking/slots.ts, PR #149).
  const nowRef = new Date();

  const range = await loadPublicSlotsByDate(
    admin,
    // HON-48: built from the same studio fields as fetchPublicSlotsAction
    // (lib/booking/public-slots.ts), so the two cannot disagree.
    publicRangeContext(
      studio,
      { id: params.serviceId, default_duration_minutes: service.default_duration_minutes },
      chosen.id,
    ),
    dates,
    nowRef,
    // Only the EARLIEST date is wanted, so generating candidates for the rest
    // of the horizon is work nobody reads. Measured: without this the bulk pass
    // answered in 1.5-2.3s whenever slots existed, because `buildDaySlots` ran
    // over every open day in the window and formatted each label through Intl.
    { stopAfterFirstMatch: true },
  );

  if (!range.ok) {
    // A read that failed is NOT "no availability". Reporting `date: null` here
    // would tell the client the studio is booked solid to the horizon on the
    // strength of a query that never answered.
    logInternalBookingError("public_next_available_range_read_failed", {
      studioId: studio.id,
    });
    return { ok: false, error: PUBLIC_BOOKING_GENERIC_ERROR };
  }

  // `byDate` is ascending and contains only dates that HAVE an offerable slot,
  // so the first group is the earliest available date and an empty list means
  // the horizon really is exhausted.
  return { ok: true, date: range.byDate[0]?.date ?? null };
}

// BOOK-01 Tranche 1. A COMMITTED booking now returns the client's management
// URL and the TRUE confirmation-email outcome, so the browser that created the
// appointment always leaves with a working path to it, exactly the contract
// the reschedule surface has carried since the 0171 amendment
// (app/reschedule/[token]/actions.ts:598-617).
//
// `manageUrl` goes ONLY to that authorised browser. It is built from the raw
// token this request minted, and the command stored only that token's SHA-256,
// so the URL is never persisted, never logged, never put in an analytics event,
// an ops alert, an audit row or an error message.
//
// SCOPE, STATED HONESTLY: this closes the case where the appointment commits
// and the provider then fails or is switched off. It does NOT cover the process
// dying after COMMIT but before this response reaches the browser. There is no
// response in that case. That case remains covered by the existing recovery
// paths (the authenticated client portal, which mints its own HMAC management
// token per appointment, and the 24h/2h reminder passes, whose window query
// never consults `confirmation_sent_at`). Tranche 1 does not claim otherwise.
export type PublicBookResult =
  | {
      ok: true;
      appointmentId: string;
      // HON-47: null when the studio offers none of cancel, reschedule or the
      // portal online, so the card never links into a refusal.
      manageUrl: string | null;
      confirmationEmailStatus: ConfirmationEmailStatus;
      // HON-47. Which email links and card actions the studio offers, so the
      // confirmation copy never promises one it withdrew. Required: no caller
      // may leave the studio's policy to a permissive default.
      selfService: { cancellation: boolean; reschedule: boolean };
    }
  | {
      ok: false;
      error: string;
      code?:
        | "slot_taken"
        | typeof NEW_CLIENT_WAITLIST_REFUSAL_CODE
        // NEW-CLIENT-MODE-01. `closed` or an UNREADABLE admission mode. Distinct
        // from the waitlist refusal because there is no waitlist to join, and
        // returned whether or not credentials were presented so it cannot be
        // used to probe an invitation.
        | typeof NEW_CLIENT_ADMISSION_REFUSAL_CODE
        // WAIT-03B B2. A scoped invitation was presented and did not authorise
        // THIS request. Distinct from the plain waitlist refusal so a caller can
        // tell "you need an invitation" from "your invitation doesn't cover this".
        | "invitation_refused"
        // P2-1. The invitation was CONSUMED and the booking then did not commit.
        // Distinct from every retryable code, because the one thing this visitor
        // must not be told is "try another time".
        | "invitation_consumed"
        /**
         * The invitation is spent and THIS SERVER CANNOT SAY whether the atomic
         * booking committed. Structurally separate from `invitation_consumed`,
         * which asserts no appointment exists.
         */
        | "invitation_booking_indeterminate"
        /**
         * 0313. The response was lost but the database confirms the booking
         * committed. Carries the appointment start it holds.
         */
        | "invitation_already_booked";
      startsAt?: string;
    };

export async function publicBookAppointmentAction(formData: FormData): Promise<PublicBookResult> {
  const slug = trimmed(formData.get("slug"));
  const serviceId = trimmed(formData.get("service_id"));
  const startsAtRaw = trimmed(formData.get("starts_at"));
  // HON-48. Empty means No preference. Checked against the database's own list
  // of who may be offered for this service once the service is known.
  const chosenPractitioner = parseChosenPractitionerId(formData.get("practitioner_id"));
  const name = trimmed(formData.get("name"));
  const email = trimmed(formData.get("email")).toLowerCase();
  // SMS consent checkbox (PR Twilio v1). Opt-in only; the field is
  // absent on older form posts. False keeps the existing email-only
  // flow intact. The server-side consent gate below decides whether
  // a "true" here actually stamps sms_consent_at.
  const smsConsent = formData.get("sms_consent") === "true";
  // Optional marketing/analytics consent (opt-in; false unless explicitly
  // checked). Captured after a successful booking; declining never blocks it.
  const marketingConsent = parseMarketingConsent(
    formData.get(MARKETING_CONSENT_FIELD),
  );
  const phone = nullable(formData.get("phone"));
  const notes = nullable(formData.get("notes"));
  // PR #163. "How did you hear about us?" optional answer. Empty
  // string -> null. Non-empty value MUST be in the canonical option
  // set; an unknown value throws synchronously and surfaces as the
  // generic public booking error below so a probing caller cannot
  // enumerate the option set via the form. Validation lives in
  // lib/booking/referral-source.ts so the form, the action, and
  // every reader stay in sync.
  let referralSource: string | null = null;
  try {
    referralSource = parseReferralSource(formData.get("referral_source"));
  } catch {
    return {
      ok: false,
      error: "We couldn't read your booking form. Please refresh and try again.",
    };
  }

  // Public booking new/existing split. The first-step UI choice is
  // posted as client_type and is the source of truth for two rules:
  //   * client_type = "new" requires a consultation service.
  //   * client_type = "existing" requires an active (non-archived)
  //     client to already exist in the studio under the submitted
  //     normalized email; the action MUST NOT create a new client
  //     here and MUST NOT reveal whether the email exists in an
  //     archived row.
  // An older client (pre-PR public form, replayed cache, etc.) that
  // omits client_type is rejected with the same generic missing-
  // choice message; we never silently fall back to the old "new or
  // existing" lookup because that path would let an existing-client
  // intent be silently downgraded to a new-client insert. The error
  // is generic so a probing visitor cannot tell which field was
  // missing.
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
  // Phone required for new public booking submissions. The existing-
  // client lookup below intentionally never writes the submitted phone
  // back onto an existing clients row (security: prevents a public
  // booker from injecting a phone into someone else's record), so this
  // requirement does NOT retroactively break legacy clients whose
  // stored phone is null. Internal practitioner booking goes through a
  // separate code path and is not affected.
  if (!phone) {
    return { ok: false, error: "Please enter a phone number." };
  }

  // Rate limit (v1) BEFORE any DB read/write or email send. Stricter than
  // slot fetch: 5/10min per (IP, slug) + 3/hour per (email, slug). Fails
  // open when Upstash is unconfigured or down: a limiter outage must never
  // block a real booking. No appointment is created and no email is sent
  // when limited.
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

  // HON-47. RETURNING-CLIENT ONLINE BOOKING follows the studio's client portal
  // flag. It is NOT new-client admission: new_client_admission_mode below stays
  // the only authority for people who are not yet clients, and is not read
  // here. Refused before any read or write, so nothing is mutated. The
  // existing-email case under client_type=new is caught after the lookup below.
  const clientSelfService = clientSelfServicePolicyFromStudio(studio);
  if (clientType === "existing" && !clientSelfService.portal) {
    return { ok: false, error: clientOnlineBookingDisabledMessage(studio.name) };
  }

  // =====================================================================
  // P0 NEW-CLIENT WAITLIST ADMISSION GATE — SERVER AUTHORITY
  // =====================================================================
  // UI gating is not sufficient. An old tab, a cached page, a replayed
  // request, a direct server-action call, modified client JavaScript or a
  // hand-forged form can all reach this action with client_type=new after the
  // studio has been put into waitlist mode.
  //
  // Enablement is derived from the SERVER-RESOLVED studio slug (never a
  // browser-supplied value), and the refusal happens HERE: before the readiness
  // read, before the service read, before the slot re-verification, and
  // therefore before any client insert, appointment command, intake creation,
  // booking notification, or booking-conversion analytics. No business state
  // can be mutated on the refused path.
  //
  // client_type=existing is deliberately NOT intercepted. Returning clients
  // keep their entire booking path: this gate is admission control for NEW
  // intake only, not a studio-wide stop.
  //
  // WAIT-03B B2. A scoped invitation is the ONE way past this gate. The offer is
  // authorised here but NOT consumed here: consumption happens one round trip
  // before the appointment command below, so a request that fails validation in
  // between does not burn the recipient's only invitation.
  //
  // The capability is deliberately not checked at this point. Checking it here
  // and acting on it later would rebuild the check-then-act split that B1.5c
  // retired the `validate_` oracle to eliminate. It is proved inside the locked
  // redeem instead.
  const invitationToken = trimmed(formData.get("invitation_token"));
  const invitationCapability = trimmed(formData.get("invitation_capability"));
  let invitationAuth: BookingAuthorization | null = null;

  // WAIT-03 B3 / P2-B. CREDENTIALS ARE PROCESSED AS CREDENTIALS, WHATEVER THE
  // FLAG CURRENTLY SAYS.
  //
  // This block used to be entered ONLY when `isNewClientWaitlistEnabled` was
  // true, which tied an ALREADY-ISSUED invitation's authority to a setting the
  // operator can change afterwards. An invitation issued while the waitlist was
  // on, redeemed after it was turned off, took the ORDINARY new-client path:
  // the appointment was created, `authorizeInvitationForBooking` never ran, and
  // `consumeInvitationForBooking` — reached only from an authorised result —
  // never ran either. So the recipient hash was not checked, the scope was not
  // checked, and the invitation stayed LIVE with an appointment already booked
  // against it. The one guarantee the slice exists to provide switched itself
  // off, silently, with no request looking any different.
  //
  // The flag governs ADMISSION: whether a visitor presenting nothing may book
  // as a new client. It does not govern AUTHORITY, and it must not be able to
  // erase authority already carried by a live invitation. So the entry
  // condition is now the OR: the gate applies, or credentials were presented.
  //
  // PRESENTING EITHER HALF IS ENOUGH TO BE HELD TO IT. A request carrying a
  // capability with no token has no invitation to authorise and is refused
  // rather than waved onto the ordinary path — a caller does not get to opt out
  // of invitation handling by omitting the half that identifies the invitation.
  const invitationPresented = Boolean(invitationToken) || Boolean(invitationCapability);
  // NEW-CLIENT-MODE-01. `open` is the ONLY mode in which a new client books
  // normally. Re-derived here from the server-resolved studio, so a stale tab
  // cannot book around it.
  //
  // THE FOUR STATES ARE NOT ONE BOOLEAN, and collapsing them was a P1. The
  // three non-ordinary states differ in exactly one respect - whether a valid
  // scoped invitation may still admit the client:
  //
  //   waitlist -> the ORDINARY path refuses, and a valid scoped invitation is
  //               the ONE exception that may authorise. This is the WAIT
  //               invitation lifecycle and it is preserved unchanged below.
  //   closed   -> no PUBLIC new-client booking. Until 0323 is applied, nobody new
  //               books: a previously issued invitation must not override a
  //               studio its owner has closed. Once 0323 is applied (the marker
  //               answers true) a person presenting BOTH halves of an invitation
  //               is sent on to authorizeInvitationForBooking like a waitlist
  //               studio's invitee; everyone else is still refused here.
  //   unknown  -> fail closed. A failed read must not be recoverable by
  //               presenting credentials.
  //
  // `admissionGateApplies` alone could not tell those apart, so an invitation
  // issued while a studio was WAITLISTED went on booking after the owner
  // switched to CLOSED, and booked identically when the admission read failed.
  const admission = await getNewClientAdmissionMode(studio);
  const admissionGateApplies = !newClientMayBook(admission);

  // BEFORE any invitation can be authorised. The refusal is returned whether or
  // not credentials were presented and never consults them, so `closed` and
  // `unknown` cannot be turned into an oracle for whether an invitation is
  // valid - and `authorizeInvitationForBooking` is not reached at all, so no
  // invitation is consumed on a path that cannot produce a booking.
  //
  // EXISTING CLIENTS ARE OUTSIDE THIS AUTHORITY: the condition is
  // clientType === "new", exactly as the ordinary gate below.
  //
  // 0323: the ONLY exception is a CLOSED studio, both invitation halves presented, and the
  // database rule applied (the marker). The marker is read only in that case. A failed or absent
  // marker, an unreadable mode, and any request without both halves keep the refusal below.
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

  // Reaching here with the gate on means the mode is WAITLIST - the one state
  // with an invitation exception - so the selector below is unchanged.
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
      // Every refusal reason collapses to ONE message. A visitor probing with a
      // forwarded link learns only that it did not work here -- never whether the
      // token exists, whether it belongs to this studio, whether the address
      // matched, or which half of the scope failed.
      //
      // WHICH refusal is a question of TRUTH, not of which branch we are in.
      // `NEW_CLIENT_WAITLIST_BOOKING_REFUSAL` says the studio is not taking new
      // clients right now. With the gate ON that is true whether or not the
      // caller also posted a stray capability, so the selector there is
      // UNCHANGED from B2: a named token gets the invitation answer, anything
      // else gets the admission one. With the gate OFF it is simply false — the
      // studio IS taking new clients — so the admission refusal is never
      // returned on that path.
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

  // Public-only past-time guard: reject a start instant at or before now,
  // before any DB write or email. Absolute UTC comparison (start is parsed
  // from the submitted ISO). The horizon check above allows "today", so a
  // today-but-already-passed slot is caught here. Existing slot
  // re-verification and DB conflict handling below are unchanged.
  if (start.getTime() <= Date.now()) {
    return {
      ok: false,
      error: "That time is no longer available. Please choose another time.",
      code: "slot_taken",
    };
  }

  const admin = createAdminClient();

  // Self-serve publish soft-gate (defense in depth): refuse booking
  // submissions to studios that aren't publicly bookable yet. The
  // /book/[slug] page renders a calm equivalent message when this is
  // true, so a UI submission only reaches here if the caller bypassed
  // the rendered surface. Same sanitized copy as the slot probe.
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

  // New-client consultation guard. Server is the source of truth: the
  // UI filters the picker to consultation services when client_type
  // is "new", but a forged or replayed form post could still submit
  // any active service id. The same predicate is shared by the UI
  // helper (lib/booking/consultation.ts) so the visible list and the
  // server gate cannot drift apart. Rejected attempts surface the
  // explicit copy from the spec; no internal state is leaked.
  //
  // WAIT-03 B3 / P2-A. `isBookableByNewClient` is the SAME predicate one level
  // up: it adds the `active` half of this rule, which the read above has
  // already applied as a query filter, so the behaviour here is unchanged. The
  // point is that the invitation route can now ask the identical question of a
  // row it fetched itself, instead of restating "what counts as a consultation"
  // a second time and drifting.
  if (clientType === "new" && !isBookableByNewClient(service)) {
    return { ok: false, error: NEW_CLIENT_MUST_BOOK_CONSULTATION_ERROR };
  }

  // HON-48. A named practitioner must be one the database offers for this
  // service right now (owner switch on, eligible, publicly named). The booking
  // command re-checks the gate under the studio lock; this gives the visitor a
  // plain refusal before any client row is considered.
  if (!chosenPractitioner.ok) {
    return { ok: false, error: PRACTITIONER_UNAVAILABLE_MESSAGE };
  }
  const practitionerChoiceId = chosenPractitioner.id;
  if (practitionerChoiceId) {
    const offered = await loadPractitionerChoices(admin, studio.id, serviceId);
    if (!offered.some((o) => o.id === practitionerChoiceId)) {
      return { ok: false, error: PRACTITIONER_UNAVAILABLE_MESSAGE };
    }
  }

  // Re-verify slot is free. Use the studio's local date, not the
  // UTC date: a 10pm Toronto booking would otherwise look up slots
  // for the next calendar day.
  const dateStr = localDateString(start, studio.timezone);
  // Advisory only: a classified failed read defers to the locked command.
  // Discovery still fails closed; successful empty reads still refuse here.
  try {
    const slots = await getPublicSlots(admin, studio, dateStr, service, practitionerChoiceId);
    const free = slots.some((s) => new Date(s.start).getTime() === start.getTime());
    if (!free) {
      // CODED, so the invitation screen can say the time was just taken. This is
      // the path a LOST RACE takes: the winner's appointment makes the time not
      // free here, before the booking command is ever reached. Without the code
      // the invitation fell through to its generic "couldn't complete" copy.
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

  // P0-5: match existing client by EXACT normalized_email equality on
  // the clients.normalized_email generated column installed by migration
  // 0032. ILIKE matching is unsafe for payment / identity flows because
  // it folds whitespace + casing inconsistently and can return the
  // wrong row in the presence of near-duplicates. The unique index
  // clients_studio_normalized_email_uniq backs this lookup.
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail) {
    return { ok: false, error: "Enter a valid email address." };
  }

  // Active-only existing-client lookup. Archived clients (migration
  // 0050) MUST NOT match here. If they did, a public booker who knows
  // an archived client's email could attach a brand new appointment
  // to the archived row, and the appointment would then disappear
  // from Chloe's active client list because the parent client is
  // hidden. The archived-collision case is detected below in the
  // 23505 race-fallback branch, where we re-read the unique-index
  // winner WITHOUT this filter so we can distinguish "no winner" from
  // "winner is archived" and return a non-revealing error.
  // The preferred name rides on this existing read (missing-column-safe), so the bell can name an EXISTING client without a second lookup.
  const { data: existingClientRaw, error: lookupErr } = await readWithPreferredName((includePreferred) =>
    admin
      .from("clients")
      .select(`${preferredNameColumn(includePreferred)}id, name, email, phone, sms_consent_at, sms_opted_out_at`)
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
  } | null;
  if (lookupErr) {
    // PR #261: sqlstate code + studioId + salted email fingerprint;
    // drop raw DB message. The fingerprint correlates repeated
    // failures for one booker without writing their raw email.
    logInternalBookingError("public_booking_client_lookup_failed", {
      code: dbErrorCode(lookupErr),
      studioId: studio.id,
      emailFingerprint: hashFingerprint(normalizedEmail),
    });
    return { ok: false, error: PUBLIC_BOOKING_GENERIC_ERROR };
  }

  // SEC-004. KNOWING AN EMAIL IS NOT PROOF OF OWNING IT.
  //
  // Nothing on this public surface proves the booker controls the address they
  // typed. An active client matched by that address used to be adopted as the
  // appointment's client (client_type=existing by design, client_type=new
  // because the lookup above did not look at the type), so anyone who knew a
  // client's email could put appointments on their record, stamp SMS consent
  // against it and have their reminders sent to that client.
  //
  // So this ACTION never attaches a public submission to an existing client.
  // (The database command still re-resolves the email under its own lock: an
  // ACTIVE client that appears between this lookup and that commit is adopted,
  // a narrow residual that needs the DB-side refusal requested as 0256 and is
  // pinned by tests/app/book/sec-004-public-booking-no-attach.test.ts.) Ownership is
  // proved where it already is: the secure client portal's emailed single-use
  // link, from which a returning client books (app/portal/rebook-actions.ts).
  // The one exception is an AUTHORIZED invitation, whose recipient hash already
  // proves control of the invited address.
  //
  // PRIVACY. The refusal is the archived-client collision copy, verbatim, so an
  // active match, an archived match and (for client_type=existing) no match at
  // all are the SAME answer; the booker never learns a client exists. It
  // returns before anything is written, consent included, and before any
  // invitation is spent. The residual, stated rather than hidden: client_type=new
  // with an UNMATCHED email still books, so new-vs-matched stays distinguishable
  // by outcome, bounded by the per-IP and per-email limits above. Closing that
  // would mean confirming every public booking.
  if (invitationAuth?.kind !== "authorized" && (existingClient || clientType === "existing")) {
    logInternalBookingError("public_booking_identity_unconfirmed", {
      studioId: studio.id,
      emailFingerprint: hashFingerprint(normalizedEmail),
    });
    return { ok: false, error: archivedClientCollisionError(studio.name) };
  }

  // HON-47. After the SEC-004 gate above, only an AUTHORIZED invitation reaches
  // here with a matched email. A visitor who chose "new" but whose email matches an ACTIVE client
  // would take the existing-client branch below and book as that client, so
  // the returning-client rule applies here too. Placed BEFORE the invitation is
  // consumed and before any write. The copy is the same neutral sentence used
  // above, which does not say "returning client" and so does not confirm that
  // the email is on file.
  if (existingClient && !clientSelfService.portal) {
    return { ok: false, error: clientOnlineBookingDisabledMessage(studio.name) };
  }

  // WAIT-03B B2 / P3-A. CONSUME THE INVITATION HERE -- before the client
  // resolution below, which is the first thing in this action that can WRITE a
  // clients row.
  //
  // It used to sit one round trip before the appointment command, which read
  // well but meant a refused consume returned after a brand-new client row had
  // already been inserted: an orphan that existed only because the attempt got
  // part way. Consuming first removes that case structurally rather than
  // cleaning up after it -- nothing is deleted, because nothing is created.
  //
  // This stays on the UNCONDITIONAL path. Pushing it inside the new-client
  // branch would look narrower and would be wrong: a booking that took the
  // existing-client branch would then reach the appointment WITHOUT consuming.
  //
  // Order still holds: authorise (gate, above) -> consume -> appointment. The
  // capability is proved inside this command's own locked transaction, so a
  // bearer token that somehow reached this line still cannot mutate.
  //
  // The window in which the offer is spent but no appointment exists is now the
  // client resolution plus the appointment command rather than a single round
  // trip. Every exit inside that window routes through
  // invitationConsumedWithoutBooking(), so none of them can hand back retryable
  // copy for an invitation that is already gone.
  let consumedInvitationId: string | null = null;
  // WAIT-03. THE AUTHORITATIVE ENTRY ID, kept server-side for the conversion
  // record below. The locked redemption is the ONLY authority on which entry
  // was just spent: it is not the submitted email, not the resolved client, not
  // "the studio's oldest invited entry" and not the newest invitation. Every
  // one of those can name somebody else's entry -- two prospects invited in the
  // same round, a shared household address, an entry requeued after a release.
  // So the id travels from the command that spent it, and nowhere else.
  let redeemedEntryId: string | null = null;
  // 0313. WITH THE FLAG ON, NOTHING IS REDEEMED HERE. The command below redeems
  // and books in one transaction, so a refused booking leaves the invitation
  // live. Flag off, the redeem-first path that follows is unchanged.
  const invitedCommand =
    invitationAuth?.kind === "authorized" && waitlistBookingCommandEnabled()
      ? invitationAuth
      : null;
  if (invitationAuth?.kind === "authorized" && !invitedCommand) {
    const redeemed = await consumeInvitationForBooking(
      invitationAuth,
      invitationCapability,
    );
    if (redeemed.kind !== "redeemed") {
      // Nothing has been written yet, so this exit leaves no trace at all.
      return {
        ok: false,
        error:
          "We couldn't confirm your invitation. Please reopen the link from your email and try again.",
        code: "invitation_refused",
      };
    }
    // BOTH are kept, and they answer different questions. The invitation id is
    // the OPERATIONAL evidence the recovery log already records; the entry id
    // is what the conversion command is scoped by. Neither substitutes for the
    // other, so the existing recovery path is untouched.
    redeemedEntryId = redeemed.entryId;
    consumedInvitationId = invitationAuth.invitation.invitationId;
  }

  // The single exit for "the offer is spent and no appointment exists". The
  // invitation ID is recorded so an operator can find the entry and BOOK THE
  // CLIENT DIRECTLY through the operator surface -- the offer itself cannot be
  // reissued, because release_new_client_waitlist_entry answers
  // `already_redeemed` once redeemed. The raw token and the capability are
  // secrets and are never logged.
  /**
   * The invitation is spent and the booking's fate is UNKNOWN.
   *
   * 0195 commits the appointment, its audit row and the conversion together, so
   * a lost response does NOT mean the transaction rolled back — the appointment
   * may already exist. Reporting that as `invitation_consumed` told the
   * recipient nothing was booked and told the operator to book the time
   * directly, which is how one prospect ends up holding two appointments.
   *
   * NOTHING IS RETRIED HERE, deliberately. Checking is safe; booking again is
   * not, and this server cannot check without inventing a second authority.
   */
  const invitationBookingIndeterminate = (code: string): PublicBookResult => {
    console.error(
      JSON.stringify({
        // ITS OWN EVENT NAME. Logging this under the consumed-without-booking
        // event would put an unknown outcome in an operator queue whose name
        // promises there is no appointment.
        event: "waitlist_invitation_booking_outcome_indeterminate",
        studioId: studio.id,
        invitationId: consumedInvitationId,
        code,
        source: "public_booking",
        // OPERATOR GUIDANCE, and it is not "book the client directly".
        // VERIFY WHETHER AN APPOINTMENT EXISTS BEFORE ANY MANUAL BOOKING.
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

  // RESOLVED here, or CREATED inside the commit transaction. Creating a client
  // before the locked admission decision would leave an ORPHAN for a request
  // the owner had just refused, so the new-client path defers it. The final id
  // is a `const` bound at the commit, below.
  let resolvedClientId: string | null = null;
  // Only ever reached when the TRANSPORT failed, where every path below returns
  // before using it. Named so it cannot be mistaken for a real id in a log.
  const NO_CLIENT_RESOLVED = "__transport_failed__";
  let clientName: string;
  // The client's preferred name where THIS action read the client row; `undefined` = the row was not read here (a new client, or one the command adopted),
  // so the notification asks the bounded display-name loader instead.
  let clientPreferredName: string | null | undefined;
  let clientPhone: string | null;
  // SMS consent state used by the SMS confirmation attempt at the
  // bottom. Tracked through both client branches so the dispatch
  // logic below has a stable view regardless of whether the client
  // was new or existing. Existing-client opt-out is preserved as-is;
  // only consent_at can be stamped from this public surface.
  let clientSmsConsentAt: string | null = null;
  let clientSmsOptedOutAt: string | null = null;
  // Set only on the 0313 command path; run strictly after a committed booking.
  let deferredConsentStamp: (() => Promise<void>) | null = null;

  // No-enumeration gate for the existing-client path. When the
  // visitor said "I am an existing client" but the studio has no
  // ACTIVE client under this email, the action MUST NOT silently
  // insert a new row, MUST NOT reveal that an archived row exists,
  // and MUST NOT acknowledge any internal state. The same generic
  // error is returned whether the email is unknown OR archived
  // (archived rows naturally fall through to "no active match"
  // because the lookup above filters archived_at IS NULL). New
  // clients still take the INSERT path below; the existing-client
  // path can only succeed when existingClient is truthy.
  if (clientType === "existing" && !existingClient) {
    // P3-A: the offer is already spent on this path.
    if (consumedInvitationId) return invitationConsumedWithoutBooking("client_not_resolved");
    return { ok: false, error: EXISTING_CLIENT_NO_MATCH_ERROR };
  }
  if (existingClient) {
    // P0 hardening: an unauthenticated public booking MUST NOT
    // modify the existing client's clinical/profile record. The
    // previous "backfill phone if newly provided" code allowed a
    // public booker who knows a real client's email to inject a
    // phone number into that client's record without proving
    // ownership of the account.
    //
    // We use the existing client's stored name + phone exactly as
    // they are on file. The submitted public `name` / `phone`
    // values are NOT written back to the clients row. They are
    // still allowed to flow into the appointment / notes for THIS
    // appointment (so a re-typed display name in a confirmation
    // email reflects what the booker entered), but the stored
    // identity record is left intact.
    //
    // To update a client's stored demographics, an authenticated
    // practitioner must edit the record from the in-app client
    // page. A future verified-account-ownership flow (e.g. a
    // signed magic-link to claim or merge a client identity) is
    // a separate, scoped change that has NOT been made in this
    // branch.
    resolvedClientId = existingClient.id;
    clientName = existingClient.name;
    clientPreferredName = existingClient.preferred_name ?? null;
    clientPhone = existingClient.phone;
    clientSmsConsentAt = existingClient.sms_consent_at ?? null;
    clientSmsOptedOutAt = existingClient.sms_opted_out_at ?? null;

    // 0313. WITH THE FLAG ON, THIS WRITE MUST NOT PRECEDE PROOF. The invitation is
    // `authorized` here only by the recipient's email hash; the CAPABILITY is
    // proved inside redeem_and_book_waitlist_invitation. Stamping consent first
    // let a holder of a live link, a bogus capability and a known email and phone
    // record write-once SMS consent on an existing client that the later refusal
    // could not undo. So with the flag on the stamp is DEFERRED until the command
    // has returned a committed booking (`deferredConsentStamp`, below). Flag off,
    // the invitation was already redeemed above (proof first), so it keeps its place.
    const stampExistingClientConsent = async (): Promise<void> => {
      // SMS consent stamp for existing clients is gated by two rules:
      //   1. The client must not already be opted out (STOP is sticky).
      //   2. The submitted phone must normalize to the same digits as
      //      the stored phone. Without this, anyone who knows a real
      //      client's email could opt them into SMS by typing a
      //      different phone number on the public form.
      // We also do not overwrite an already-set sms_consent_at; the
      // earlier source-of-truth wins.
      if (
        smsConsent &&
        clientSmsOptedOutAt == null &&
        clientSmsConsentAt == null
      ) {
        const submittedDigits = normalizePhoneForMatch(phone);
        const storedDigits = normalizePhoneForMatch(existingClient.phone);
        if (
          submittedDigits.length > 0 &&
          submittedDigits === storedDigits
        ) {
          // G3 / 0211: consent is write-once, so the stamp is a conditional
          // FIRST write; an overlapping booking that got there first, or a STOP
          // that landed meanwhile, is adopted from the row rather than lost
          // (lib/booking/public-consent-stamp.ts).
          const stamp = await stampPublicBookingConsent(admin, existingClient.id, new Date().toISOString());
          if (stamp.result === "error") {
            // Soft fail. The booking and the email path must not break
            // because of a consent-stamp error; future bookings can
            // re-attempt. We log a sanitized error and proceed.
            // PR #261: sqlstate code + studioId + salted email
            // fingerprint; drop raw DB message.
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
    // DEFERRED TO THE COMMIT TRANSACTION, and that is the whole point.
    //
    // This used to insert the client here, through its own PostgREST request,
    // before the appointment command ran. The admission read at the top of this
    // action is NOT commit-time authority: the owner can change the mode in
    // between, so a request that began under `open` could leave a client row
    // behind for a booking that was then refused. Guarding only the appointment
    // command could not have helped - the orphan is created before it runs.
    //
    // `create_public_appointment_for_new_client` instead takes the studios row
    // lock, decides admission, and only then resolves-or-creates the client and
    // creates the appointment, as ONE commit. It returns the id it used.
    //
    // The unique-violation race this branch used to handle cannot occur there:
    // that same row lock serialises same-studio bookings, so the command's
    // lookup-then-insert is safe. The ARCHIVED-client collision is still a real
    // answer and comes back as its own outcome below.
    clientName = name;
    clientPhone = phone;
    clientSmsConsentAt = smsConsent ? new Date().toISOString() : null;
    clientSmsOptedOutAt = null;
  }

  // BOOK-01 P2-B. REQUIRED CONFIGURATION IS RESOLVED BEFORE THE DURABILITY
  // BOUNDARY. `getRequiredAppOrigin()` THROWS by design when
  // NEXT_PUBLIC_APP_ORIGIN is absent in production (lib/app-origin.ts:38-46),
  // it deliberately offers no hone.care or localhost fallback, because a
  // wrong-domain link mailed to a real client is worse than a refusal. This
  // call used to sit ~250 lines BELOW the command, so a missing origin threw
  // AFTER the appointment and its audit row had committed: the booking existed,
  // the client saw an error, and no management URL was ever produced.
  //
  // Resolved here, the same misconfiguration refuses cleanly and durably:
  // nothing is committed, no audit row, no token hash persisted, no
  // client-facing success. It is a deterministic config failure, so failing
  // closed before the write is the only honest order. Mirrors the reschedule
  // surface, which already resolves the origin before minting its successor
  // token (app/reschedule/[token]/actions.ts:744-754).
  let appOrigin: string;
  try {
    appOrigin = getRequiredAppOrigin();
  } catch (err) {
    const errorClass = err instanceof Error ? err.name : "unknown";
    logInternalBookingError("public_booking_app_origin_unresolved", {
      studioId: studio.id,
      errorClass,
    });
    // P3-A: the offer is already spent on this path.
    if (consumedInvitationId) return invitationConsumedWithoutBooking("client_not_resolved");
    return { ok: false, error: PUBLIC_BOOKING_GENERIC_ERROR };
  }

  const appointmentToken = generateAppointmentToken();
  // Migration 0170. The appointment and its MANDATORY appointment_audit row are
  // created by one command, in one transaction. Previously this route inserted
  // the appointment here and the audit row ~80 lines later in a second
  // statement whose error was discarded, so a confirmed public booking could
  // exist with no audit trail: production carries exactly one such row.
  //
  // Everything authoritative is derived inside the command from current
  // database state: duration from the LOCKED service row, end time from that
  // duration, status, the owner practitioner, and the capacity/buffer columns
  // (trigger-derived). There is no parameter for a custom duration, an
  // outside-hours override, or a status, so this caller cannot request one. The
  // command re-validates studio/client/service tenancy and the full public
  // availability contract under the studio lock, independently of the slot
  // re-check above.
  //
  // WAIT-03. AN INVITATION BOOKING COMMITS THROUGH 0195, AND ONLY THROUGH IT.
  //
  // `create_waitlist_public_appointment` composes this same command with the
  // conversion record in ONE transaction, so the entry cannot end up converted
  // behind a booking that never happened, nor booked while still reading
  // `invited`. The application used to own that ordering — book, then record,
  // and hope — which is why a conversion failure could only ever be logged and
  // repaired by hand.
  //
  // THE ORDINARY PATH IS UNTOUCHED. A visitor with no invitation still reaches
  // `create_public_appointment` with exactly the arguments it always had; the
  // branch is on the server-derived `redeemedEntryId`, never on anything
  // submitted.
  const commitArgs = {
    p_studio_id: studio.id,
    p_client_id: resolvedClientId,
    p_service_id: serviceId,
    p_starts_at: start.toISOString(),
    p_cancellation_token_hash: hashAppointmentToken(appointmentToken),
    p_notes: notes,
    p_referral_source: referralSource,
  };
  // The narrowing is EARNED the same way the conversion call earned it below:
  // `redeemedEntryId` is a `let`, so a const binding is what makes the argument
  // provably non-null without a cast.
  const atomicEntryId = redeemedEntryId;
  // COMMIT-TIME ADMISSION, FOR NEW CLIENTS ONLY.
  //
  // Both new-client branches - ordinary and invited - commit through the one
  // guarded command. It takes the studios row lock, decides admission for the
  // operation it is actually performing (`book`, or `invited_book` when an entry
  // id is present), resolves-or-creates the client, and creates the appointment,
  // all in ONE transaction. So an owner who closes the studio first wins and
  // nothing is written, and an invitation cannot carry a booking past CLOSED.
  //
  // AN EXISTING CLIENT IS UNTOUCHED. `clientType` is the branch, and the
  // existing-client path reaches the same commands it always did with the same
  // arguments, consulting no admission authority at any point.
  // HON-146: whether the client chose a practitioner for THIS command, exactly
  // as dispatched below (an invitation and an existing client's waitlist
  // conversion never carry one). Otherwise it is a No-preference booking, and
  // the owners get a copy of the new-booking email.
  const clientChosePractitioner =
    !invitedCommand && practitionerChoiceId != null && (clientType === "new" || !atomicEntryId);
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
    ? await admin.rpc(
        // HON-48. A named practitioner commits through the v2 command (0225),
        // which carries the 0416 gate. No preference keeps today's command.
        practitionerChoiceId
          ? "create_public_appointment_for_new_client_v2"
          : "create_public_appointment_for_new_client",
        {
        ...commitArgs,
        p_client_name: clientName,
        p_client_email: email,
        p_client_phone: clientPhone,
        // Only when this command is the one creating the row; a resolved client
        // keeps whatever consent it already had.
        p_sms_consent_at: resolvedClientId ? null : clientSmsConsentAt,
        // SERVER-DERIVED and TEMPORARY: the transition fact 0204 cannot read for
        // itself, consulted only while the row is unstamped.
        p_legacy_bridge_waitlist: newClientAdmissionLegacyBridgeWaitlist(studio.slug),
        // NULL is the ordinary path; non-null composes 0195's conversion.
        p_entry_id: atomicEntryId,
        ...(practitionerChoiceId ? { p_practitioner_id: practitionerChoiceId } : {}),
      })
    : atomicEntryId
    ? await admin.rpc("create_waitlist_public_appointment", {
        ...commitArgs,
        // SERVER-DERIVED, from the locked redemption that just spent it. Never
        // the submitted email, the resolved client, or queue order.
        p_entry_id: atomicEntryId,
      })
    : practitionerChoiceId
    ? await admin.rpc("create_public_appointment_v2", {
        ...commitArgs,
        p_practitioner_id: practitionerChoiceId,
      })
    : await admin.rpc("create_public_appointment", commitArgs);
  const commandRow = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
  const rawCommandResult = (commandRow?.result as string | undefined) ?? null;

  // 0313. THE UNCERTAIN OUTCOME, AND THE REFUSALS THAT LEAVE THE INVITATION LIVE.
  //
  // An error from the command is not a verdict: the transaction may have
  // committed before the answer was lost. Ask the database, which is the only
  // authority, before saying anything. `live` means nothing happened and the
  // invitation is still usable. Anything else is reported as unknown and leaves a
  // durable item for the owner (idempotent per invitation); the derived
  // "Needs your attention" list is the safety net if even that write fails.
  if (invitedCommand && rpcErr) {
    // FAIL CLOSED when the flag is on but the command does not exist (0313 not
    // applied): never fall back to redeem-first. Nothing ran, nothing was spent.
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
    // The answer was lost but the booking committed: say so, with the time the
    // database holds, instead of the "couldn't confirm" copy.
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
        // Best effort: the derived list still shows this entry.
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
    // Nothing was written and the invitation is as it was.
    return {
      ok: false,
      error:
        "We couldn't confirm your invitation. Please reopen the link from your email and try again.",
      code: "invitation_refused",
    };
  }

  // THE COMMIT-TIME REFUSALS, answered before anything was written.
  //
  // Reaching either means the world moved after this action's own reads - the
  // owner changed the mode, or this email resolved to an archived client under
  // the lock. Both come back INSTEAD of a booking, so there is nothing to undo.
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

  // HON-48. The choice itself was refused (the owner switched it off, or the
  // practitioner stopped offering the service, since the page loaded). A new
  // client has no row yet, so this must precede the "no client resolved" guard
  // below, which would otherwise answer with the generic error. The visitor can
  // fix this by choosing again, so say so. Nothing was written.
  if (
    !rpcErr &&
    !invitedCommand &&
    rawCommandResult !== null &&
    PRACTITIONER_CHOICE_REFUSALS.has(rawCommandResult)
  ) {
    return { ok: false, error: PRACTITIONER_UNAVAILABLE_MESSAGE };
  }

  // The id the COMMAND used - resolved under the lock, or created by it. For an
  // existing client it is the one this action already resolved.
  //
  // NOT a refusal when the TRANSPORT failed. `rpcErr` means the answer was lost,
  // not that nothing happened: the transaction may have committed, so claiming
  // "no client" here would report a spent invitation as unbooked. That case is
  // INDETERMINATE and is handled below, which is why this guard excludes it.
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

  // THE WINNING CLIENT'S OWN CONTACT STATE WINS over the submission.
  //
  // The command may have adopted a row this action never saw - another writer
  // created the same-studio email first, and the unique-violation re-read took
  // it. Keeping the typed values would then send the post-commit SMS to the
  // SUBMITTED phone, under SUBMITTED consent, for an appointment belonging to a
  // client whose stored phone or consent differs. So whenever the command
  // reports a profile, it replaces what was typed.
  if (commandRow?.client_name !== undefined && commandRow?.client_name !== null) {
    // A different row than the one read above (adopted by the command): its preferred name is unknown here.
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
  }
  // 0195 speaks a superset: `created_and_converted` for success, and the nested
  // command's own refusal re-emitted under an `appointment:` prefix. Unwrapping
  // it here keeps ONE vocabulary in play rather than two.
  //
  // SCOPE HONESTY: on the invitation path the refusal branches further down are
  // unreachable — `consumedInvitationId` and `redeemedEntryId` are assigned
  // together, so the consumed-without-booking exit returns first. The unwrapped
  // code's observable effect today is the word in that operator log line.
  const normalized = atomicEntryId || invitedCommand
    ? normalizeWaitlistBookingResult(rawCommandResult)
    : null;
  // THE VERDICT IS THE MAPPER'S, AND IT IS NOT RE-DERIVED FROM A STRING.
  //
  // An earlier revision collapsed all three non-success kinds to their `code`
  // and then asked `commandResult === "created"`. That threw the mapper's
  // answer away: an unrecognised bare `created`, and a nested
  // `appointment:created`, both collapsed back to the word "created" and were
  // saved from booking only by the command happening to return a null
  // appointment id. Defence in depth that depends on the thing it defends
  // against is not depth. `didCommit` reads the KIND.
  const didCommit =
    normalized === null ? rawCommandResult === "created" : normalized.kind === "created";
  // The string form is still what the refusal branches and the operator log
  // speak, so it is derived separately and never consulted for the verdict.
  const commandResult =
    normalized === null ? rawCommandResult : normalized.kind === "created" ? "created" : normalized.code;
  const createdId =
    didCommit && commandRow?.appointment_id ? (commandRow.appointment_id as string) : null;
  // Authoritative row timestamp, straight from the command's own INSERT.
  const createdAtIso = (commandRow?.created_at as string | undefined) ?? null;

  // -----------------------------------------------------------------------
  // P2-1. THE INVITATION IS ALREADY SPENT. If the appointment did not commit,
  // this visitor must NOT be handed retryable copy: "choose another time"
  // invites them back to a link that can no longer book anything, and the
  // second attempt then fails with a message explaining none of it.
  //
  // This runs BEFORE the slot/horizon/operator branches below precisely so it
  // wins over them, and it covers a transport error as well as a closed refusal
  // code -- from the redeem's point of view both mean "spent, no booking".
  //
  // Logged with this file's existing public-booking convention. The invitation
  // ID is recorded so an operator can find the entry and BOOK THE CLIENT
  // DIRECTLY through the operator surface -- the offer itself cannot be
  // reissued, because release_new_client_waitlist_entry answers
  // `already_redeemed` once redeemed. The raw token and the capability are
  // secrets and are never logged.
  // -----------------------------------------------------------------------
  // P3-A. Keyed on `!createdId`, NOT on `commandResult !== "created"`. If the
  // command ever answered `created` without an appointment_id, the old guard
  // let it through to the generic-error branch below: invitation spent, generic
  // copy, no `invitation_consumed` code and no event. Reachable only if the
  // accepted command is internally inconsistent -- exactly the case worth
  // failing closed on.
  if (consumedInvitationId && (rpcErr || !createdId)) {
    // A LOST RESPONSE IS NOT A ROLLBACK, and for an ATOMIC command the two are
    // genuinely different states. `create_waitlist_public_appointment` may have
    // committed the appointment, the audit row and the conversion before the
    // answer went missing, so the honest report is "unknown", not "nothing
    // happened". The deterministic case — the command answered, and its answer
    // was a refusal — keeps the existing consumed-without-booking semantics.
    if (rpcErr) return invitationBookingIndeterminate("command_error");
    return invitationConsumedWithoutBooking(commandResult ?? "no_result");
  }

  // Expected business refusals come back as closed result codes, never as a
  // thrown Postgres error. Each maps to copy the visitor already sees today; a
  // code we do not recognise falls through to the generic message rather than
  // leaking anything about why.
  if (!rpcErr && commandResult && !didCommit) {
    // Exactly the codes the command can emit for an unavailable time. It
    // reports every collision (overlap, buffer, block, break) as
    // `time_unavailable`, so there is no separate `buffer_conflict` to map.
    //
    // `not_a_public_slot` belongs HERE, not in the operator bucket below. It
    // means the submitted instant is no longer an offered slot, which is
    // exactly what a visitor sees when a conflict is cancelled between this
    // action's slot re-check and the command taking the studio lock, removing an
    // after-conflict anchor. That visitor should be told to pick another time,
    // not handed a generic "contact the studio" dead end.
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
    // HON-48. The choice itself was refused (the owner switched it off or the
    // practitioner stopped offering the service since the page loaded). The
    // visitor can fix this by choosing again, so say so.
    if (PRACTITIONER_CHOICE_REFUSALS.has(commandResult)) {
      return { ok: false, error: PRACTITIONER_UNAVAILABLE_MESSAGE };
    }
    // invalid_client / no_practitioner /
    // studio_not_found are all operator-visible states, never the visitor's
    // fault to fix, and must not distinguish "wrong studio" from "no such row".
    logInternalBookingError("public_booking_command_refused", {
      code: failureCode(null, commandResult),
      studioId: studio.id,
      emailFingerprint: hashFingerprint(normalizedEmail),
    });
    return { ok: false, error: PUBLIC_BOOKING_GENERIC_ERROR };
  }

  if (rpcErr || !createdId) {
    // sqlstate 23P01 = exclusion_violation (actual-overlap GiST). HB001 =
    // migration 0152's soft-buffer trigger (public booking never bypasses the
    // buffer; the slot generator already filters buffer-proximate times, so this
    // only fires on a rare race). Both map to the SAME safe copy, never the raw
    // DB message or SQLSTATE. A rejected booking must NOT trigger a confirmation
    // email, so we return before any send path.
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
    // PR #261: sqlstate code + studioId + salted email fingerprint;
    // drop raw DB message (the appointments row carries free-text notes,
    // so its error text must never reach logs on a public surface).
    logInternalBookingError("public_booking_insert_failed", {
      code: dbErrorCode(rpcErr),
      studioId: studio.id,
      emailFingerprint: hashFingerprint(normalizedEmail),
    });
    return { ok: false, error: PUBLIC_BOOKING_GENERIC_ERROR };
  }

  // 0313 command path only: the capability was proved and the booking committed, so the
  // existing client's write-once SMS consent may now be recorded. Soft-fail, as before.
  // `clientSms*` hold the COMMITTED values (overwritten from the command's row above),
  // so an already-recorded consent or a STOP is respected.
  // H1: the stamp targets and compares against `existingClient`, so it runs only when the
  // booking's committed client IS that client; any other id writes nothing.
  if (deferredConsentStamp && existingClient && committedClientId === existingClient.id) {
    await deferredConsentStamp();
  }

  // The appointment is COMMITTED (create_public_appointment returned 'created'),
  // together with its audit row. Everything from here on is a post-commit,
  // fail-soft side effect and must never roll the booking back.
  //
  // The confirmation/notification senders take an Appointment, but they read
  // only id / starts_at / ends_at / duration_minutes (lib/email/send-appointment.ts
  // :360-383, :423, :507-515, :534-542). Every one of those comes back from the
  // command as an AUTHORITATIVE value, so the payload is built from the command's
  // own return rather than by re-reading the row.
  //
  // This is deliberate. An earlier revision re-read the row and gated the sends
  // on that read succeeding, which meant one transient SELECT failure would
  // silently skip the confirmation email. The raw `appointmentToken` lives only
  // in memory and only its SHA-256 is persisted (`cancellation_token_hash`), so
  // the send must depend on nothing that can fail after the commit.
  //
  // BOOK-01 Tranche 1 AMENDS THE REST OF THIS NOTE. It used to say the email is
  // the ONLY carrier of the token and that losing it is unrecoverable. Neither
  // is true any more, and one was never quite true: this action's own success
  // response now carries the management URL to the authorised browser, and a
  // committed appointment was already recoverable through the authenticated
  // client portal and the 24h/2h reminder passes, both of which mint a stateless
  // HMAC management token from the appointment id (lib/booking/tokens.ts) that
  // /manage, /cancel and /reschedule all accept. Delivering the email still
  // matters (it is the client's durable copy) but a provider failure is no
  // longer a dead end.
  const created = {
    id: createdId,
    starts_at: commandRow?.starts_at as string,
    ends_at: commandRow?.ends_at as string,
    duration_minutes: commandRow?.duration_minutes as number,
    created_at: createdAtIso as string,
  } as unknown as import("@/lib/types/database").Appointment;

  // BOOK-01 P2-A. THE POST-COMMIT LAW.
  //
  // `create_public_appointment` has returned 'created', so the appointment and
  // its audit row are DURABLE. From here to the return, every operation is an
  // OPTIONAL secondary effect, and none of them may turn a committed booking
  // into `{ ok: false }` or an exception. Before this helper existed, several
  // could: `getTreatmentTimeContextForEmail` throws outright on a read error
  // (lib/treatment-time/queries.ts:256-258), and `ensureIntakeForClient`,
  // `recordEmailAttempt`, the practitioner notification and `revalidatePath`
  // are none of them proven throw-free. Any one of them would have surfaced a
  // committed booking as a failure with no management URL.
  //
  // Fail-soft is NOT silence: each failure records safe internal evidence and
  // degrades exactly one enrichment. Same shape as the reschedule surface's
  // `attempt()` (app/reschedule/[token]/actions.ts:918-945).
  //
  // SECRECY. Never `err.message`. A template, provider or URL-parsing error can
  // carry the recipient address or a management URL that embeds the RAW token.
  // Only the error's NAME (a fixed class like "TypeError") plus ids we already
  // own are recorded.
  //
  // SCOPE. This contains unexpected APPLICATION EXCEPTIONS. It cannot contain
  // process termination: if the host kills this function after the commit there
  // is no response to carry anything, and that case stays owned by the portal
  // and reminder recovery paths.
  // Bound once, so the evidence the helper records cannot depend on anything
  // that might change (or be re-narrowed) later in this response.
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
      // `errorClass` (not `errorName`) because the PII guard bans any key or
      // expression matching /\w*[nN]ame\w*/ in a booking log payload: a
      // deliberately blunt rule that catches clientName/practitionerName, and
      // widening it to admit an exception would weaken it. The CLASS is
      // extracted here so no `err.name` expression appears inside the logged
      // payload at all. Never `err.message`: it can carry the recipient address
      // or a URL embedding the raw token.
      const errorClass = err instanceof Error ? err.name : "unknown";
      logInternalBookingError(event, {
        appointmentId: evidenceAppointmentId,
        studioId: evidenceStudioId,
        errorClass,
      });
      return fallback;
    }
  };

  // -----------------------------------------------------------------------
  // WAIT-03. RECORD THE CONVERSION. The lifecycle is REDEEM -> BOOK -> RECORD
  // and this is the third step, placed here because this is the first line at
  // which the appointment is DURABLE: `create_public_appointment` answered
  // `created` AND handed back an appointment id, and the invitation-spent guard
  // above has already turned every other outcome into a refusal.
  //
  // WITHOUT THIS, a successful invitation booking left the entry in `invited`
  // forever: the prospect has an appointment, the queue still shows them as
  // waiting to hear back, the admission round's allowance is never reconciled,
  // and the next operator sweep can invite the same person again. Nothing else
  // in the product writes `converted` -- this command is its only author.
  //
  // ORDER IS A SAFETY PROPERTY, NOT A STYLE CHOICE. Conversion is terminal:
  // `remove_new_client_waitlist_entry` answers `not_removable` on a converted
  // entry, so there is no operator undo for a conversion recorded against a
  // booking that then failed. Running it after the commit means the record can
  // only ever be late, never wrong.
  //
  // `clientId` is the resolved client this appointment was actually created
  // for, whichever branch produced it -- existing, newly inserted, or the
  // unique-race winner -- because the command above was given this same value.
  // -----------------------------------------------------------------------
  //
  // The narrowing is EARNED: `redeemedEntryId` is a `let`, so TypeScript drops
  // its narrowing inside the closure below. Binding a const here is what makes
  // the argument provably non-null without a cast or a `!`.
  // WAIT-03. THERE IS NO SECOND CONVERSION WRITER, AND THAT IS THE POINT.
  //
  // This is where the application used to record the conversion, AFTER the
  // appointment had committed, with a comment explaining that the record could
  // "only ever be late, never wrong". Late was still wrong for the operator: a
  // refused or unreachable conversion left a booked client sitting on an
  // `invited` entry, and the only repair was by hand from a log line.
  //
  // 0195 now performs appointment, mandatory audit and conversion in ONE
  // transaction, so by the time `created` is read above, the entry is already
  // converted. Calling `record_new_client_waitlist_conversion` again here would
  // be a second writer for a fact that is already true — at best a no-op
  // answering `not_invited`, at worst a second interpretation of who converted.
  //
  // `record_new_client_waitlist_conversion` itself is still load-bearing — 0195
  // composes it inside the transaction. Its TypeScript wrapper
  // `recordInvitationConversion` now has NO caller anywhere in the application;
  // it is left in place for the integration that will own the operator-side
  // repair path, and saying so plainly is better than implying a caller that
  // does not exist.

  // AUTHORITATIVE PRACTITIONER. `commandRow.practitioner_id` is the practitioner
  // the appointment was actually assigned to, resolved inside the transaction
  // under the studio lock. It is the ONLY source downstream may use.
  //
  // This route used to pre-fetch "the current active owner" BEFORE the RPC and
  // then use that object for the notification row, the practitioner email
  // recipient and the practitioner name shown to the client. Those could
  // diverge: if ownership changed, or the owner was deactivated, between the
  // pre-fetch and the command's own lookup, the appointment committed to
  // practitioner B while every notification still named and emailed A. That is
  // an attribution and privacy defect, so the pre-fetch is gone.
  //
  // Metadata is re-read by EXACT (id, studio_id), never by "current active
  // owner", which could resolve to someone else if activity changed again right
  // after commit. This read is best-effort: the appointment is already
  // committed and nothing here may fail the booking.
  const assignedPractitionerId =
    (commandRow?.practitioner_id as string | null | undefined) ?? null;
  type AssignedPractitioner = StaffRecipient;
  const assignedPractitioner: AssignedPractitioner | null = assignedPractitionerId
    ? await postCommit<AssignedPractitioner | null>(
        "public_booking_practitioner_lookup_threw",
        null,
        async () => {
          const { data: pr, error: prErr } = await admin
            .from("practitioners")
            .select("id, user_id, display_name, email")
            .eq("id", assignedPractitionerId)
            .eq("studio_id", studio.id)
            .maybeSingle();
          if (prErr || !pr) {
            // Safe, non-PII operational signal. Downstream degrades to the
            // studio-name fallback and skips the practitioner-specific email
            // rather than risking a stale recipient.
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
  // Client-facing practitioner label. Never the practitioner's email (HON-48):
  // a blank display name reads "your practitioner". Falls back to the studio
  // name when there is no assigned practitioner or the metadata read failed.
  const practitionerDisplayName =
    clientFacingPractitionerName(assignedPractitioner) ?? studio.name;

  // PR #164. Fire-and-forget practitioner notification. The
  // appointment row is committed at this point; a failure inside
  // the helper logs to ops_alerts but does NOT roll back the
  // booking. Body is composed from the same data we already used
  // for the email + SMS confirmations -- no tokens, no secrets, no
  // PII beyond the client name + service name + start time the
  // appointment detail page already exposes to studio members.
  // BOOK-01 P2-A: the helper itself is synchronous and documented never to
  // throw, but the `body` template is evaluated EAGERLY at this call site, so a
  // date/timezone formatting failure would propagate from here. Contained.
  // The notification names the client by their DISPLAY name (the calendar's field: preferred where set), never the legal identity.
  const notificationName =
    clientPreferredName === undefined
      ? await loadCommunicationName(admin, studio.id, clientId, clientName)
      : notificationClientName({ name: clientName, preferred_name: clientPreferredName });
  await postCommit("public_booking_practitioner_notification_threw", undefined, () => {
    // Built INSIDE the closure: a date or timezone formatting failure is contained here, after the booking committed, and loses only the notification.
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

  // Fire-and-forget marketing/analytics consent capture. The appointment is
  // already committed, so this NEVER fails or delays the booking (a failed
  // insert only logs a safe, PII-free signal). Records exactly one
  // booking_tracking_consents row (migration 0106), consent bookkeeping only,
  // separate from clinical/payment consent. No provider is contacted and no
  // data is sent anywhere; this only stores whether the client opted in.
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
      // Consent capture must never break a confirmed booking.
    }
  })();

  // The appointment_audit row is NO LONGER written here. Migration 0170 writes
  // it inside create_public_appointment, in the same transaction as the
  // appointment, so it cannot be skipped or silently fail. Its shape is
  // unchanged: actor_type 'client', actor_id null, action 'created', details
  // { source: 'public_booking', email, notes }, with the email read from the
  // client row inside the command rather than passed across the boundary.

  // Fire-and-forget provider-agnostic conversion tracking (booking_confirmed).
  // Fully gated inside dispatchBookingConversion: sends NOTHING unless the
  // studio has an enabled provider config AND its token decrypts, so this is
  // inert in production today. Never throws; a confirmed booking must not fail
  // because tracking failed. No clinical data / no raw email/phone is logged.
  void dispatchBookingConversion({
    studioId: studio.id,
    appointmentId: createdId,
    eventTimeUnixSeconds: Math.floor(
      new Date(createdAtIso as string).getTime() / 1000,
    ),
    consentGranted: marketingConsent,
    email: normalizedEmail,
    phone: clientPhone,
    serviceModality: service.modality,
    eventSourceUrl: `${appOrigin}/book/${slug}`,
  });
  // Emails. New confirmation + reminder + reschedule URLs use the random
  // appointment_token column; legacy /cancel/[hmac] route still validates
  // older in-flight links.
  const cancellationUrl = `${appOrigin}/cancel/${appointmentToken}`;
  const rescheduleUrl = `${appOrigin}/reschedule/${appointmentToken}`;
  // SMS carries one neutral /manage/<token> link that surfaces both
  // reschedule and cancel after the studio's policies. Email still
  // includes the separate cancel + reschedule URLs above; SMS used
  // to mirror them and now does not, per the pilot direction change
  // away from encouraging cancel/reschedule from inside the SMS.
  const manageUrl = `${appOrigin}/manage/${appointmentToken}`;
  // Note: the HMAC-fallback generateCancellationToken() call previously
  // sat here purely to keep the import "used". It has been removed; the
  // public booking flow now depends exclusively on
  // generateAppointmentToken() above (stored hash-only at rest as
  // appointments.cancellation_token_hash; the raw token lives only in the
  // confirmation-email URL). Legacy HMAC links remain verifiable on the
  // /cancel/[token] route via verifyCancellationToken inside the resolver,
  // but no new HMAC links are minted here.

  // Ensure an in-progress intake exists for this client and attach the link
  // to the confirmation email. Returns null if they already have a submitted
  // or reviewed intake on file, in which case the email omits the section.
  //
  // BOOK-01 P2-A: the helper already returns null for EXPECTED read/insert
  // errors, but it carries no outer try/catch, so an unexpected throw would
  // have escaped. A null fallback degrades exactly one thing: the email and
  // SMS omit the intake link, and never a committed booking. Deliberately ONE
  // attempt: no retry inside this response path.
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

  // Studio toggle: skip the confirmation email entirely if disabled.
  // Email reporting is truthful: recordEmailAttempt atomically increments
  // confirmation_send_attempts AND stamps confirmation_sent_at only when
  // the Resend call actually succeeded. The old code path stamped the
  // timestamp unconditionally, which falsely advertised delivery.
  //
  // BOOK-01 Tranche 1: that same verdict is now REPORTED to the caller.
  // `disabled` is the honest default: the studio switched confirmations off,
  // which is a configuration rather than a failure, and still returns the
  // management URL. Only a provider success may move it to `sent`.
  let confirmationEmailStatus: ConfirmationEmailStatus = "disabled";
  if (studio.send_confirmation_emails) {
    // BOOK-01 P2-A: the treatment-time enrichment is the one dependency here
    // that throws OUTRIGHT rather than returning an error,
    // `getTreatmentTimeContextForEmail` raises on any read failure
    // (lib/treatment-time/queries.ts:256-258). A null line degrades the email's
    // optional context and nothing else, so the confirmation still goes out.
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
    // BOOK-01 P2-A: `sendEmailSafely` returns `{ ok: false }` rather than
    // throwing, so a provider refusal already lands on the truthful path below.
    // What is NOT proven throw-free is everything around it: subject/HTML/text
    // composition and the ICS builder. An unexpected throw there resolves to the
    // same shape as a refusal, so it reports `failed`: we do not know the client
    // received anything, and claiming otherwise would be a lie.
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
    // The status reflects the PROVIDER, not the bookkeeping write below: if
    // recording the attempt fails, the client still did (or did not) get the
    // email, and what we report must match what actually happened. This is set
    // BEFORE the write for exactly that reason: the write cannot upgrade a
    // refusal to `sent`, nor downgrade a real send to `failed`.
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

  // SMS confirmation attempt (PR Twilio v1). Strictly independent of
  // the email flow above: every gate check happens inside
  // sendBookingConfirmationSmsToClient, including the studio toggle,
  // consent_at, opted_out_at, phone normalization, and the
  // claim_sms_send race guard. The helper returns ok/skipped/error
  // and never throws; the booking succeeds regardless of the SMS
  // outcome and the email attempt tracking above is untouched. We
  // await so the serverless function does not exit before the Twilio
  // POST resolves; the helper bounds itself with a 15-second timeout.
  //
  // BOOK-01 P2-A: verified: `sendOne` wraps the provider call in try/catch and
  // returns a result object, so the documented "never throws" holds for the send
  // itself. It is NOT total: the consent/toggle gate and the `claim_sms_send`
  // race guard run BEFORE that try. Contained at the boundary rather than by
  // editing the helper, so SMS product behaviour is unchanged by this PR.
  await postCommit("public_booking_confirmation_sms_threw", undefined, () =>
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
  // Migration 0047: studio owners can opt out of the practitioner
  // new-booking notification. Default true preserves existing
  // behavior. Client confirmation email above is gated separately
  // via send_confirmation_emails and is NOT affected by this toggle.
  // Recipients: the AUTHORITATIVE assigned practitioner (a failed metadata read
  // sends them nothing, never a stale owner), and for a No-preference booking
  // every active owner too (HON-146, Sam 5 Dec), one email per person
  // (lib/booking/new-booking-recipients.ts). A named booking emails only the
  // chosen practitioner.
  if (studio.notify_practitioner_on_new_booking !== false) {
    const owners: StaffRecipient[] = clientChosePractitioner
      ? []
      : await postCommit<StaffRecipient[]>("public_booking_owner_lookup_threw", [], () =>
          loadActiveOwners(admin, studio.id),
        );
    for (const recipient of newBookingEmailRecipients(assignedPractitioner, owners)) {
      // BOOK-01 P2-A: secondary by definition: the CLIENT's booking must not
      // depend on notifying staff. Each send is contained on its own.
      await postCommit("public_booking_practitioner_email_threw", undefined, () =>
        sendBookingNotificationToPractitioner({
        nameReader: admin,
          appointment: created,
          service,
          studio,
          practitionerName:
            recipient.display_name?.trim() ||
            recipient.email ||
            "Practitioner",
          practitionerEmail: recipient.email as string,
          clientName,
          clientEmail: email,
          clientPhone,
          notes,
          appointmentUrl: `${appOrigin}/calendar/${createdId}`,
          // PR #163. Already-labelled practitioner-facing string;
          // null when the visitor declined to answer.
          referralSourceLabel: referralSourceLabel(referralSource),
        }),
      );
    }
  }

  // BOOK-01 P2-A: cache revalidation is a studio-side nicety. `revalidatePath`
  // throws when called outside a request scope, and a stale calendar is a far
  // smaller problem than a committed booking reported as an error.
  await postCommit("public_booking_revalidate_threw", undefined, () => {
    revalidatePath("/calendar");
    revalidatePath("/calendar/upcoming");
  });

  // Post-response, bounded: a PostHog outage must never make a COMMITTED
  // public booking report failure to the client (P1/P2-ANALYTICS-03).
  // `captureServerEvent` is already non-blocking and documented never to throw
  // (lib/analytics/server.ts:110-117 wraps `after()` in try/catch), but the
  // property allowlisting runs synchronously first, so it is contained too.
  // The payload carries studio scope only, never a token, URL or client id.
  await postCommit("public_booking_analytics_threw", undefined, () =>
    captureServerEvent({
      actor: { kind: "studio", id: studio.id },
      event: "public_appointment_booked",
      properties: { studio_id: studio.id, source: "public_booking" },
    }),
  );

  // THE BOOKING IS COMMITTED, and the client leaves with a usable path to it
  // whatever the email did. `manageUrl` goes ONLY to this authorised browser,
  // it is never persisted, logged, alerted on or reported.
  return {
    ok: true,
    appointmentId: createdId,
    manageUrl: clientManagePageAllowed(clientSelfService) ? manageUrl : null,
    confirmationEmailStatus,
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

// PR #164. Short "weekday Month day" label used in the practitioner
// notification body for a new booking. Kept local because the
// notification builder is the only caller; the rest of the action
// uses email-template helpers that build the day label themselves.
// en-US locale matches the existing notification + email styling.
function formatDayLabel(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(d);
}

// Public booking readiness probe. Two small admin-scoped reads:
//   * head:true exact count on services where active=true
//   * the STUDIO-WIDE day-of-week defaults marked is_open with both times
//     present (lib/booking/public-readiness.ts): the rule both booking commands
//     apply, so a studio whose only open weekly hours are a practitioner's own
//     is refused here, not at every submit (Codex P2 on #1977)
// Mirrors the dashboard checklist and the /book/[slug] page gate, so
// every public surface enforces the same predicate.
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
      readOpenStudioWideWeeklyDays(admin, studioId),
    ]);
  const openAvailabilityDaysCount = countOpenWeeklyDays(availabilityRows);
  return {
    bookable: isPubliclyBookable({
      activeServicesCount: activeServicesCount ?? 0,
      openAvailabilityDaysCount,
    }),
  };
}
