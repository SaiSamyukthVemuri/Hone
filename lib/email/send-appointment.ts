import { createHash } from "node:crypto";
import { clientFacingPractitionerName } from "@/lib/email/client-facing-practitioner-name";
import { Resend } from "resend";
import { createProjectedEmailOperationDispatchAdapter } from "./operation-dispatch";
import { parseEmailOperationAuthority, parseEmailOperationRender, type EmailOperationRender } from "./operation-state";
import { generateCancellationToken } from "@/lib/booking/tokens";
import { generateIntakeLinkUrl } from "@/lib/intake/queries";
import { buildTreatmentTimeLine } from "@/lib/treatment-time/format";
import { loadTreatmentTimeNameFields } from "@/lib/treatment-time/client-first-name";
import { loadCommunicationName, loadCommunicationNameForAppointment } from "@/lib/clients/communication-name-loader";
import { isMissingColumnError } from "@/lib/db/missing-column";
import type { ClientIdentityFields } from "@/lib/clients/identity";
import { isE2eFakeResendEnabled } from "./e2e-fake-resend";
import { safeLog } from "@/lib/logging/safe-log";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FROM_ADDRESS, getResendTransport } from "@/lib/email/client";
import { appointmentEmailAddress, forAppointmentEmail } from "@/lib/booking/studio-location";
import {
  buildFromHeader,
  resolveReplyTo,
  studioClientContactEmail,
  type StudioEmailIdentity,
} from "@/lib/email/studio-identity";
import {
  buildClientConfirmationEmail,
  buildPractitionerNotificationEmail,
  buildCancellationEmail,
  type CancellationActorRole,
} from "@/lib/email/templates/appointment";
import {
  build24hReminderEmail,
  build2hReminderEmail,
  buildNoShowFollowupEmail,
} from "@/lib/email/templates/reminders";
import { buildPostcareEmail } from "@/lib/email/templates/postcare";
import { buildIntakeRequestEmail } from "@/lib/email/templates/intake-request";
import { emailBookingReference, emailIntakeReference } from "@/lib/email/booking-reference";
import {
  buildIntakeReminderEmail,
  type IntakeReminderKind,
} from "@/lib/email/templates/intake-reminder";
import { buildIcs } from "@/lib/booking/ical";
import {
  clientSelfServicePolicyFromStudio,
  studioManagesAppointments,
  type ClientSelfServiceStudioFlags,
} from "@/lib/booking/client-self-service-policy";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import type { Appointment, Service, Studio } from "@/lib/types/database";

// Token-FREE studio portal login URL for the "secure client portal" CTA in
// transactional emails. Returns null when the studio has no slug so the CTA is
// simply omitted. NOT a magic link: the client enters their email at this page
// to receive a secure sign-in link.
//
// HON-47: also null when the studio has turned client portal access off, so no
// email variant ever links a client to a portal that will refuse them.
function portalLoginUrlForStudio(
  studio: Pick<Studio, "slug"> & ClientSelfServiceStudioFlags,
): string | null {
  if (!clientSelfServicePolicyFromStudio(studio).portal) return null;
  const slug = studio.slug?.trim();
  if (!slug) return null;
  return `${getRequiredAppOrigin()}/portal/login?studio=${encodeURIComponent(slug)}`;
}

type AnyAppointment = Appointment;

// HON-47. The ONE place the client email variants decide which self-service
// links they carry. Applied here in the senders, not at the call sites, so every
// caller (public booking, portal rebook, reschedule, staff booking, the reminder
// cron) inherits it and a future caller cannot forget it. Default policy, all
// TRUE, passes every URL through unchanged.
function selfServiceLinksFor(
  studio: ClientSelfServiceStudioFlags,
  urls: { cancellationUrl: string; rescheduleUrl: string | null },
): { cancellationUrl: string | null; rescheduleUrl: string | null } {
  const policy = clientSelfServicePolicyFromStudio(studio);
  return {
    cancellationUrl: policy.cancellation ? urls.cancellationUrl : null,
    rescheduleUrl: policy.reschedule ? urls.rescheduleUrl : null,
  };
}

// HON-47. "Book another" links reach returning-client online booking, which the
// portal flag governs.
function rebookUrlFor<T extends string | null | undefined>(
  studio: Studio,
  rebookUrl: T,
): T | undefined {
  return clientSelfServicePolicyFromStudio(studio).portal ? rebookUrl : undefined;
}

// Typed delivery result so call sites can stamp DB columns conditionally.
// Replaces the old safeSend() void return that silently swallowed Resend
// errors. Callers MUST inspect `ok` before treating a send as delivered.
//
// MSG-LOG-RAW-ERROR: `error` is a CLOSED category, never free text. Callers log
// it and store it (portal notification_email_error, the receipt failure row,
// ops-alert details), so it must never carry the destination (the old
// "Invalid recipient: <to>" did) or the provider's own message, which can echo
// a recipient or account address. The provider detail is dropped here.
export const EMAIL_SEND_FAILURES = [
  "not_configured",
  "no_recipient",
  "invalid_recipient",
  "provider_rejected",
  "provider_unavailable",
  "timeout",
  "unknown",
] as const;
export type EmailSendFailure = (typeof EMAIL_SEND_FAILURES)[number];

export type EmailSendResult =
  | { ok: true; messageId?: string }
  | { ok: false; error: EmailSendFailure; retryable: boolean };

const RESEND_TIMEOUT_MS = 15_000;

/** The send payload, derived from the transport itself so the real client and
 *  the E2E fake cannot drift apart from what this path actually builds. */
type EmailPayload = Parameters<
  NonNullable<ReturnType<typeof getResendTransport>>["emails"]["send"]
>[0];

type RawResendError = {
  statusCode?: number;
  name?: string;
  message?: string;
};

// Inspect Resend's error envelope and decide whether to retry. Default
// to retryable=true when the shape is unfamiliar so we don't give up on
// transient network blips. Only the status code and the error NAME are read:
// the message is never returned (see EmailSendResult).
function classifyResendError(err: RawResendError): {
  error: EmailSendFailure;
  retryable: boolean;
} {
  const status = err.statusCode;
  if (typeof status === "number") {
    if (status === 429) return { error: "provider_unavailable", retryable: true };
    if (status >= 500) return { error: "provider_unavailable", retryable: true };
    if (status >= 400) return { error: "provider_rejected", retryable: false };
  }
  // Specific Resend error names that we know are non-retryable.
  if (
    err.name === "validation_error" ||
    err.name === "invalid_to_address" ||
    err.name === "missing_required_field"
  ) {
    return { error: "provider_rejected", retryable: false };
  }
  return { error: "unknown", retryable: true };
}

export async function sendEmailSafely(opts: {
  to: string;
  subject: string;
  html: string;
  text: string;
  icsContent?: string;
  /**
   * PAY-RECEIPT-PDF. Additional files to attach, already rendered to bytes.
   *
   * There is exactly ONE Resend path in this codebase and this widens it
   * rather than forking it: a second transport would fork From-header
   * sanitisation, Reply-To handling, the 15s timeout and the retryable /
   * terminal classification that the receipt row depends on.
   */
  attachments?: ReadonlyArray<{ filename: string; content: Buffer }>;
  /**
   * COMMS-01A. Server-resolved studio identity. OPTIONAL on purpose: a caller
   * that has no studio in scope (ops alerts, team invitations — Hone speaking
   * as Hone) omits it and keeps today's exact From with no Reply-To.
   */
  studioIdentity?: StudioEmailIdentity;
}): Promise<EmailSendResult> {
  // RESCHEDULE-E2E-01. The transport is RESOLVED, not imported: in production
  // `getResendTransport()` returns the same real Resend client this used to
  // import directly, so delivery, the From header, Reply-To, the 15s timeout
  // and the retryable/terminal classification are byte-identical. Under the
  // E2E lane's server-only fake marker it returns the fake instead, which is
  // what makes a refusal deterministic rather than a live-provider accident.
  // Reading the raw `resend` export here was the bypass: the onboarding path
  // already used this resolver, the appointment path never did.
  const transport = getResendTransport();
  if (!transport) {
    return {
      ok: false,
      error: "not_configured",
      retryable: false,
    };
  }

  if (!opts.to || !opts.to.includes("@")) {
    return {
      ok: false,
      // Never the address itself: a malformed one may be a phone number.
      error: opts.to ? "invalid_recipient" : "no_recipient",
      retryable: false,
    };
  }

  // The From header is built in ONE place. `buildFromHeader` sanitises the
  // studio name, so an operator-supplied name cannot inject a header here, and
  // an absent/unsafe name yields exactly FROM_ADDRESS.
  const payload: EmailPayload = {
    from: opts.studioIdentity
      ? buildFromHeader(opts.studioIdentity.displayName)
      : FROM_ADDRESS,
    to: opts.to,
    subject: opts.subject,
    html: opts.html,
    text: opts.text,
  };
  // Reply-To is attached ONLY when the studio has a usable address. A missing
  // or malformed one omits the header rather than inventing a destination.
  if (opts.studioIdentity?.replyTo) {
    payload.replyTo = opts.studioIdentity.replyTo;
  }
  // ONE array, built once. This was previously a direct ASSIGNMENT for the
  // calendar invite, so a second `payload.attachments = [...]` for any other
  // file would have silently clobbered it. Accumulating is what makes adding
  // the receipt PDF safe.
  const attachments: Array<{ filename: string; content: Buffer }> = [];
  if (opts.icsContent) {
    attachments.push({
      filename: "appointment.ics",
      content: Buffer.from(opts.icsContent, "utf8"),
    });
  }
  if (opts.attachments) {
    attachments.push(...opts.attachments);
  }
  if (attachments.length > 0) {
    payload.attachments = attachments;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), RESEND_TIMEOUT_MS);

  try {
    // The Resend SDK doesn't accept an AbortSignal directly, so we race
    // its promise against a manually-rejected timer. Whichever resolves
    // first wins; the loser is ignored.
    const sendPromise = transport.emails.send(payload);
    const timeoutPromise = new Promise<never>((_, reject) => {
      controller.signal.addEventListener("abort", () =>
        reject(new Error("__timeout__")),
      );
    });
    const result = (await Promise.race([sendPromise, timeoutPromise])) as
      | { data: { id?: string } | null; error: RawResendError | null }
      | undefined;
    clearTimeout(timeout);

    if (!result) {
      return { ok: false, error: "unknown", retryable: true };
    }
    if (result.error) {
      const c = classifyResendError(result.error);
      return { ok: false, error: c.error, retryable: c.retryable };
    }
    return { ok: true, messageId: result.data?.id };
  } catch (err) {
    clearTimeout(timeout);
    if (err instanceof Error && err.message === "__timeout__") {
      return {
        ok: false,
        error: "timeout",
        retryable: true,
      };
    }
    // Network errors throw synchronously / asynchronously and rarely
    // carry structured shape; treat as retryable. The thrown message is not
    // returned: a transport error can quote the request it failed on.
    return { ok: false, error: "unknown", retryable: true };
  }
}

// Messaging diagnostics are a closed vocabulary. safeLog removes record IDs,
// but intentionally does not sanitize arbitrary provider text; never pass it.
const EMAIL_LOG_TYPES = new Set([
  "confirmation", "reminder_24h", "reminder_2h", "no_show",
  "intake_reminder_7d", "intake_reminder_3d",
]);
function emailTypeForLog(value: unknown): string {
  return typeof value === "string" && EMAIL_LOG_TYPES.has(value) ? value : "unknown";
}
function emailAttemptForLog(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 3 ? value : null;
}

// A failed diagnostic must not replace settlement or suppress the existing
// final-attempt event. Raw provider/RPC errors never enter this helper.
function logEmailDiagnostic(payload: string): void {
  try { safeLog.error(payload); } catch { /* Best-effort logging only. */ }
}

export type EmailType =
  | "confirmation"
  | "reminder_24h"
  | "reminder_2h"
  | "no_show";

// Atomic single-statement DB update via the record_email_attempt RPC
// (migration 0028). Increments the matching _send_attempts column AND
// stamps _sent_at only when success is true. Both branches share the
// same code path so we can't accidentally double-increment.
//
// We don't backfill or null out *_sent_at columns populated by the old
// (broken) safeSend code path. This fix applies to all new sends going
// forward. A separate optional SQL block in migration 0028 resets
// stuck attempt counters for future-dated appointments only.
export async function recordEmailAttempt(
  admin: SupabaseClient,
  appointmentId: string,
  emailType: EmailType,
  success: boolean,
): Promise<void> {
  const { error } = await admin.rpc("record_email_attempt", {
    p_appointment_id: appointmentId,
    p_email_type: emailType,
    p_success: success,
  });
  if (error) {
    logEmailDiagnostic(
      JSON.stringify({
        event: "record_email_attempt_failed",
        emailType: emailTypeForLog(emailType),
        success: success === true,
        timestamp: new Date().toISOString(),
      }),
    );
  }
}

// PR #189 (pilot safety). Email types covered by the claim_email_send
// RPC (migration 0080). no_show keeps the unclaimed 0028 path;
// postcare has its own conditional-UPDATE claim (0043).
export type ClaimableEmailType =
  | "confirmation"
  | "reminder_24h"
  | "reminder_2h"
  // PR #306: automated intake-form reminders (claim_email_send / 0098 branches).
  | "intake_reminder_7d"
  | "intake_reminder_3d";

// Atomically reserve the right to send one email of the given type
// for the given appointment (claim_email_send, migration 0080).
// Returns true when this process won the claim and should call
// Resend. Mirrors claimSmsSend (lib/sms/send-appointment.ts): the
// claim increments _send_attempts and stamps _claimed_at in one
// statement, so two overlapping cron runs can never both send.
// Errors are treated as "claim not won" so an RPC outage cannot
// cause a duplicate send.
/** Preserve the legacy fail-closed boolean contract for other email callers. */
export async function claimEmailSend(
  admin: SupabaseClient,
  appointmentId: string,
  emailType: ClaimableEmailType,
): Promise<boolean> {
  return (await claimEmailSendOutcome(admin, appointmentId, emailType)) === "claimed";
}

/** A definite DB false may advance the scan; failure to learn claim authority
 * must not. No retry, counter refund or provider action occurs in this seam. */
export async function claimEmailSendOutcome(
  admin: SupabaseClient,
  appointmentId: string,
  emailType: ClaimableEmailType,
): Promise<"claimed" | "not_claimed" | "unavailable"> {
  try {
    const { data, error } = await admin.rpc("claim_email_send", {
      p_appointment_id: appointmentId,
      p_email_type: emailType,
    });
    if (error === null && typeof data === "boolean") return data ? "claimed" : "not_claimed";
  } catch { /* A lost/throwing reply is not a proven collision. */ }
  // Fixed diagnostic only; no RPC error text, identifiers or hostile getters.
  try { console.error(JSON.stringify({ event: "claim_email_send_failed", timestamp: new Date().toISOString() })); } catch { /* Best effort cannot grant permission. */ }
  return "unavailable";
}

// Record the outcome of a CLAIMED send (record_email_result,
// migration 0080): success stamps _sent_at, both branches clear
// _claimed_at. Does NOT increment attempts; claimEmailSend already
// did. Unclaimed call sites keep using recordEmailAttempt above.
export async function recordEmailResult(
  admin: SupabaseClient,
  appointmentId: string,
  emailType: ClaimableEmailType,
  success: boolean,
): Promise<void> {
  const { error } = await admin.rpc("record_email_result", {
    p_appointment_id: appointmentId,
    p_email_type: emailType,
    p_success: success,
  });
  if (error) {
    // Do not throw. A failure here leaves the claim in place; the
    // 5-minute staleness window in claim_email_send bounds how long
    // the row stays blocked, and _sent_at remaining null means the
    // next pass may retry under the attempts cap.
    logEmailDiagnostic(
      JSON.stringify({
        event: "record_email_result_failed",
        emailType: emailTypeForLog(emailType),
        success: success === true,
        timestamp: new Date().toISOString(),
      }),
    );
  }
}

// PR #153. Threshold used to surface a final-failure ops alert.
// Matches MAX_ATTEMPTS in /api/cron/appointment-reminders/route.ts
// (which also caps retries at 3). Importing that constant would
// create a cyclic dependency; the documented contract is "three
// strikes". A future refactor can move the threshold into a single
// shared source.
const EMAIL_GIVE_UP_ATTEMPT_THRESHOLD = 3;

export function logEmailFailure(opts: {
  appointmentId: string;
  // Log-only union (never hits a DB RPC), so it can carry the claimable
  // intake-reminder types (PR #306) as well as the legacy EmailType values.
  emailType: EmailType | ClaimableEmailType;
  error: string;
  retryable: boolean;
  attemptNumber?: number;
  // PR #153. Optional studio id surfaces on the ops alert so the
  // operator can filter by studio. Cron paths that already have
  // the studio on the appointment join should pass it; legacy
  // call sites can omit and fall back to studio_id=null on the
  // alert row.
  studioId?: string | null;
}): void {
  const emailType = emailTypeForLog(opts.emailType);
  const attemptNumber = emailAttemptForLog(opts.attemptNumber);
  logEmailDiagnostic(
    JSON.stringify({
      event: "email_send_failed",
      emailType,
      retryable: opts.retryable === true,
      attemptNumber,
      timestamp: new Date().toISOString(),
    }),
  );
  // PR #153. Record a durable ops alert ONLY when the attempt was
  // the final one (3-strike cap reached or marked non-retryable).
  // Lower-numbered retryable attempts are normal noise and stay
  // log-only. Operator email is deferred in PR #153, so the alert
  // is DB + structured log only; no recursion path back through
  // this email helper exists.
  const isFinalAttempt =
    !opts.retryable ||
    (typeof opts.attemptNumber === "number" &&
      opts.attemptNumber >= EMAIL_GIVE_UP_ATTEMPT_THRESHOLD);
  if (!isFinalAttempt) return;
  // Fire-and-forget; the helper never throws to the caller.
  void (async () => {
    try {
      const { recordOpsAlert } = await import("@/lib/ops/alerts");
      await recordOpsAlert({
        severity: "warning",
        event: "email_send_gave_up",
        message: `Email ${emailType} gave up after ${attemptNumber ?? "?"} attempts.`,
        studioId: opts.studioId ?? null,
        appointmentId: opts.appointmentId,
        route: "lib/email/send-appointment",
        safeDetails: {
          email_type: emailType,
          attempt_number: attemptNumber,
          retryable: opts.retryable === true,
          failure_class: "provider_or_transport",
        },
      });
    } catch {
      // recordOpsAlert is itself try/catch'd. Swallow anything
      // exotic here so the email-send call site never sees an
      // alerting exception.
    }
  })();
}

/** The communication name for a client email, loaded at the send boundary through the CALLER's existing admin client (no new service-role
 * call site). With no reader given there is nothing to read and the stored name comes back at once. Never throws. */
async function communicationNameAtSendBoundary(nameReader: unknown, studioId: string, clientId: string | null | undefined, storedName: string): Promise<string> {
  if (!nameReader) return storedName;
  try {
    return await loadCommunicationName(nameReader, studioId, clientId, storedName);
  } catch {
    return storedName;
  }
}
async function communicationNameForAppointmentAtSendBoundary(nameReader: unknown, studioId: string, appointmentId: string, storedName: string | null): Promise<string | null> {
  if (!nameReader) return storedName;
  try {
    return await loadCommunicationNameForAppointment(nameReader, studioId, appointmentId, storedName);
  } catch {
    return storedName;
  }
}

export async function sendBookingConfirmationToClient(params: {
  appointment: AnyAppointment;
  service: Pick<
    Service,
    "name" | "default_duration_minutes" | "pre_care_instructions"
  > | null;
  studio: Studio;
  practitionerDisplayName: string | null;
  clientName: string;
  clientEmail: string;
  cancellationUrl: string;
  rescheduleUrl: string | null;
  intakeUrl: string | null;
  treatmentTimeLine: string | null;
  appBaseUrl: string;
  /** The caller's existing admin client, used ONLY to read the client's preferred name. Absent: the stored name is used and nothing is read. */
  nameReader?: unknown;
}): Promise<EmailSendResult> {
  if (!params.clientEmail) {
    return { ok: false, error: "no_recipient", retryable: false };
  }
  // HON-50. Everything below (body and .ics LOCATION) reads the email view:
  // its address is null when the owner chose booking-page-only.
  params = { ...params, studio: forAppointmentEmail(params.studio) };

  const start = new Date(params.appointment.starts_at);
  const end = new Date(params.appointment.ends_at);
  const serviceName = params.service?.name ?? "Appointment";
  const links = selfServiceLinksFor(params.studio, params);
  const { subject, html, text } = buildClientConfirmationEmail({
    clientName: params.clientName,
    studioName: params.studio.name,
    studioAddress: params.studio.address,
    studioEmail: params.studio.owner_email,
    practitionerName: params.practitionerDisplayName,
    serviceName,
    durationMinutes: params.appointment.duration_minutes,
    startsAt: start,
    endsAt: end,
    timezone: params.studio.timezone,
    cancellationUrl: links.cancellationUrl,
    rescheduleUrl: links.rescheduleUrl,
    intakeUrl: params.intakeUrl,
    portalLoginUrl: portalLoginUrlForStudio(params.studio),
    preCareInstructions: params.service?.pre_care_instructions ?? null,
    treatmentTimeLine: params.treatmentTimeLine,
    bookingReference: emailBookingReference(params.appointment.id),
  });

  // HON-58: the invite names the attendee by the name they go by (the communication name), loaded here at the send boundary.
  // A failed or slow read, a missing column or no preferred name leaves the stored name; the send never depends on the read.
  const attendeeName = await communicationNameAtSendBoundary(params.nameReader, params.studio.id, params.appointment.client_id, params.clientName);
  const ics = buildIcs({
    uid: params.appointment.id,
    start,
    end,
    summary: `${serviceName} · ${params.studio.name}`,
    location: params.studio.address ?? undefined,
    description: links.cancellationUrl
      ? `${serviceName} at ${params.studio.name}.\nCancel: ${links.cancellationUrl}`
      : `${serviceName} at ${params.studio.name}.`,
    organizerName: params.studio.name,
    organizerEmail: params.studio.owner_email,
    attendeeName,
    attendeeEmail: params.clientEmail,
  });

  return sendEmailSafely({
    studioIdentity: identityFor(params.studio),
    to: params.clientEmail,
    subject,
    html,
    text,
    icsContent: ics,
  });
}

export async function sendBookingNotificationToPractitioner(params: {
  appointment: AnyAppointment;
  service: Pick<Service, "name"> | null;
  studio: Studio;
  practitionerName: string;
  practitionerEmail: string;
  clientName: string;
  clientEmail: string;
  clientPhone: string | null;
  notes: string | null;
  appointmentUrl: string;
  // PR #163. Practitioner-facing display string for "How did you
  // hear about us?". Already mapped through referralSourceLabel by
  // the caller (the public booking action) so this helper does not
  // need to know about the canonical option set.
  referralSourceLabel: string | null;
  /** The caller's existing admin client, used ONLY to read the client's preferred name. Absent: the stored name is used and nothing is read. */
  nameReader?: unknown;
}) {
  if (!params.practitionerEmail) return;
  const start = new Date(params.appointment.starts_at);
  const end = new Date(params.appointment.ends_at);
  const { subject, html, text } = buildPractitionerNotificationEmail({
    practitionerName: params.practitionerName,
    clientName: await communicationNameAtSendBoundary(params.nameReader, params.studio.id, params.appointment.client_id, params.clientName),
    clientEmail: params.clientEmail,
    clientPhone: params.clientPhone,
    studioName: params.studio.name,
    serviceName: params.service?.name ?? "Appointment",
    startsAt: start,
    endsAt: end,
    timezone: params.studio.timezone,
    notes: params.notes,
    appointmentUrl: params.appointmentUrl,
    referralSourceLabel: params.referralSourceLabel,
    bookingReference: emailBookingReference(params.appointment.id),
  });
  await sendEmailSafely({
    to: params.practitionerEmail,
    subject,
    html,
    text,
  });
}

export async function sendCancellationEmail(params: {
  to: string;
  recipientName: string;
  clientName: string | null;
  studio: Studio;
  serviceName: string;
  durationMinutes: number;
  startsAt: Date;
  // Server-derived actor (never browser-supplied). actorName is the display name
  // (null → the safe role-only fallback); actorRole drives the label.
  actorName: string | null;
  actorRole: CancellationActorRole;
  reason: string | null;
  isClient: boolean;
  rebookUrl?: string;
  // Per-event subject reference (tests/lib/email/email-subject-sweep.test.ts).
  appointmentId: string;
  /** The caller's existing admin client, used ONLY to read the client's preferred name. Absent: the stored name is used and nothing is read. */
  nameReader?: unknown;
}): Promise<EmailSendResult> {
  if (!params.to) return { ok: false, error: "no_recipient", retryable: false };
  const { subject, html, text } = buildCancellationEmail({
    bookingReference: emailBookingReference(params.appointmentId),
    recipientName: params.recipientName,
    clientName: await communicationNameForAppointmentAtSendBoundary(params.nameReader, params.studio.id, params.appointmentId, params.clientName),
    studioName: params.studio.name,
    serviceName: params.serviceName,
    durationMinutes: params.durationMinutes,
    startsAt: params.startsAt,
    timezone: params.studio.timezone,
    actorName: params.actorName,
    actorRole: params.actorRole,
    reason: params.reason,
    isClient: params.isClient,
    rebookUrl: rebookUrlFor(params.studio, params.rebookUrl),
  });
  return sendEmailSafely({
    // ONE helper, TWO recipients. `isClient` decides who is reading:
    //   true  -> the CLIENT: brand as the studio, reply to the studio.
    //   false -> the STUDIO OWNER: stay Hone. Branding this would make the
    //            owner receive mail apparently from their own studio, with
    //            replies routed to their own postcare inbox.
    // The recipient decides the identity; the function name never does.
    studioIdentity: params.isClient
      ? identityFor(params.studio)
      : undefined,
    to: params.to,
    subject,
    html,
    text,
  });
}

type ReminderInput = {
  appointment: AnyAppointment;
  service: Pick<
    Service,
    "name" | "default_duration_minutes" | "pre_care_instructions"
  > | null;
  studio: Studio;
  practitionerDisplayName: string | null;
  clientName: string;
  clientEmail: string;
  cancellationUrl: string;
  rescheduleUrl: string | null;
  treatmentTimeLine: string | null;
  // A FRESH secure intake link, or null. The reminder cron passes non-null
  // ONLY when it decided, against LIVE intake state read after the claim,
  // that this send should carry the intake CTA. The template does not
  // re-derive eligibility.
  intakeUrl?: string | null;
};

export async function send24hReminderToClient(
  p: ReminderInput,
): Promise<EmailSendResult> {
  if (!p.clientEmail) {
    return { ok: false, error: "no_recipient", retryable: false };
  }
  // HON-50. The email view of the studio: address per visibility.
  p = { ...p, studio: forAppointmentEmail(p.studio) };

  const start = new Date(p.appointment.starts_at);
  const end = new Date(p.appointment.ends_at);
  const { subject, html, text } = build24hReminderEmail({
    bookingReference: emailBookingReference(p.appointment.id),
    clientName: p.clientName,
    studioName: p.studio.name,
    studioAddress: p.studio.address,
    practitionerName: p.practitionerDisplayName,
    serviceName: p.service?.name ?? "Appointment",
    durationMinutes: p.appointment.duration_minutes,
    startsAt: start,
    endsAt: end,
    timezone: p.studio.timezone,
    ...selfServiceLinksFor(p.studio, p),
    portalLoginUrl: portalLoginUrlForStudio(p.studio),
    preCareInstructions: p.service?.pre_care_instructions ?? null,
    treatmentTimeLine: p.treatmentTimeLine,
    intakeUrl: p.intakeUrl ?? null,
  });
  return sendEmailSafely({ studioIdentity: identityFor(p.studio), to: p.clientEmail, subject, html, text });
}

export async function send2hReminderToClient(
  p: ReminderInput,
): Promise<EmailSendResult> {
  if (!p.clientEmail) {
    return { ok: false, error: "no_recipient", retryable: false };
  }
  // HON-50. The email view of the studio: address per visibility.
  p = { ...p, studio: forAppointmentEmail(p.studio) };

  const start = new Date(p.appointment.starts_at);
  const end = new Date(p.appointment.ends_at);
  const { subject, html, text } = build2hReminderEmail({
    bookingReference: emailBookingReference(p.appointment.id),
    clientName: p.clientName,
    studioName: p.studio.name,
    studioAddress: p.studio.address,
    practitionerName: p.practitionerDisplayName,
    serviceName: p.service?.name ?? "Appointment",
    durationMinutes: p.appointment.duration_minutes,
    startsAt: start,
    endsAt: end,
    timezone: p.studio.timezone,
    ...selfServiceLinksFor(p.studio, p),
    portalLoginUrl: portalLoginUrlForStudio(p.studio),
    preCareInstructions: p.service?.pre_care_instructions ?? null,
    treatmentTimeLine: p.treatmentTimeLine,
    intakeUrl: p.intakeUrl ?? null,
  });
  return sendEmailSafely({ studioIdentity: identityFor(p.studio), to: p.clientEmail, subject, html, text });
}

// STANDALONE intake-form reminder, sent by the reminder cron at the ~24h or
// ~2h window when the studio has that appointment reminder OFF but intake
// reminders ON and the latest intake is still in_progress. When the
// appointment reminder is ON the intake nudge is COMPOSED into it instead
// (send24hReminderToClient / send2hReminderToClient take `intakeUrl`), so at
// most one email is sent per appointment per window. Carries a FRESH secure
// link minted + stamped by the caller; this function only builds + sends.
// No PII and no completion state in the subject, no medical claim, no
// delivery overclaim.
export async function sendIntakeReminderToClient(p: {
  kind: IntakeReminderKind;
  clientEmail: string;
  studioName: string;
  startsAt: Date;
  timezone: string;
  intakeUrl: string;
  // Per-event subject reference (tests/lib/email/email-subject-sweep.test.ts).
  appointmentId: string;
}): Promise<EmailSendResult> {
  if (!p.clientEmail) {
    return { ok: false, error: "no_recipient", retryable: false };
  }
  const { subject, html, text } = buildIntakeReminderEmail({
    bookingReference: emailBookingReference(p.appointmentId),
    kind: p.kind,
    studioName: p.studioName,
    intakeUrl: p.intakeUrl,
    startsAt: p.startsAt,
    timezone: p.timezone,
  });
  return sendEmailSafely({ studioIdentity: { displayName: p.studioName, replyTo: null }, to: p.clientEmail, subject, html, text });
}

export async function sendNoShowFollowupToClient(params: {
  clientName: string;
  clientEmail: string;
  studio: Studio;
  rebookUrl: string | null;
  // Per-event subject reference (tests/lib/email/email-subject-sweep.test.ts).
  appointmentId: string;
}): Promise<EmailSendResult> {
  if (!params.clientEmail) {
    return { ok: false, error: "no_recipient", retryable: false };
  }
  const { subject, html, text } = buildNoShowFollowupEmail({
    bookingReference: emailBookingReference(params.appointmentId),
    clientName: params.clientName,
    studioName: params.studio.name,
    rebookUrl: rebookUrlFor(params.studio, params.rebookUrl) ?? null,
  });
  return sendEmailSafely({ studioIdentity: identityFor(params.studio), to: params.clientEmail, subject, html, text });
}


// Postcare email sender: RENDER + PROVIDER ONLY, for both the manual and the
// automatic path. Pure renderer-around-template: takes already-loaded studio +
// appointment + service context and dispatches via Resend. It reports whether
// the provider accepted, and whether a failure is retryable. That is all.
//
// It performs NO bookkeeping. Since B8 / 0177 the claim and the settlement are
// owned by the database commands `claim_postcare_send` and
// `settle_postcare_send`, which the CALLERS invoke around this function:
// claim, then this call, then settle under the claim's exact token. Nothing
// here may write a postcare column, and no caller may derive one from this
// return value: the DB clock stamps sent_at, and the safe last_error is
// derived in SQL from the retryable boolean so no provider payload (which can
// carry recipient addresses and vendor internals) reaches a field
// practitioners read. record_email_attempt is still NOT used for postcare.
export async function sendPostcareToClient(params: {
  clientName: string;
  clientEmail: string;
  studio: Studio;
  practitionerName: string | null;
  serviceName: string | null;
  startsAt: Date | null;
  aftercareText: string | null;
  warningSignsText: string | null;
  productRecommendationsText: string | null;
  reviewUrl: string | null;
  reviewPromptText: string | null;
  // Per-event subject reference (tests/lib/email/email-subject-sweep.test.ts).
  appointmentId: string;
}): Promise<EmailSendResult> {
  if (!params.clientEmail) {
    return { ok: false, error: "no_recipient", retryable: false };
  }
  // Contact-line priority: studios.postcare_contact_email overrides
  // studios.owner_email when set. Never the client's email; if
  // neither is set we pass null and the template omits the line
  // entirely (no "Contact: undefined"). The PostcareSettingsForm UI
  // surfaces the same fallback to the practitioner.
  const studioContactEmail = postcareContactEmail(params.studio);
  const { subject, html, text } = buildPostcareEmail({
    bookingReference: emailBookingReference(params.appointmentId),
    clientName: params.clientName,
    studioName: params.studio.name,
    studioEmail: studioContactEmail,
    practitionerName: params.practitionerName,
    serviceName: params.serviceName,
    startsAt: params.startsAt,
    timezone: params.studio.timezone,
    aftercareText: params.aftercareText,
    warningSignsText: params.warningSignsText,
    productRecommendationsText: params.productRecommendationsText,
    reviewUrl: params.reviewUrl,
    reviewPromptText: params.reviewPromptText,
  });
  return sendEmailSafely({ studioIdentity: identityFor(params.studio), to: params.clientEmail, subject, html, text });
}

// Resolve which email to render in the postcare Contact line. The
// preview and the real send share this helper so they never diverge.
// Returns null when neither value is usable; the template suppresses
// the Contact line in that case.
export function postcareContactEmail(
  studio: Pick<Studio, "postcare_contact_email" | "owner_email">,
): string | null {
  // COMMS-01A: delegates to the shared authority so the postcare Contact line
  // and the transactional Reply-To can never disagree about which address is
  // the studio's client-facing contact.
  return studioClientContactEmail(studio);
}

// COMMS-01A. Build the sender identity for a client-facing send from a studio
// row we already loaded server-side. Callers never assemble headers themselves.
function identityFor(studio: {
  name?: string | null;
  postcare_contact_email?: string | null;
  owner_email?: string | null;
}): StudioEmailIdentity {
  return {
    displayName: studio.name ?? null,
    replyTo: resolveReplyTo(studioClientContactEmail(studio)),
  };
}

// Practitioner-triggered intake reissue email. Sent when the
// practitioner clicks "Request intake update" (or "Resend email" on
// an existing in-progress row) from the client profile. Independent
// of the booking-confirmation flow; carries only the secure tokenized
// link plus a neutral one-line ask. Failure is surfaced to the
// practitioner UI; no DB bookkeeping (no record_email_attempt
// equivalent for this surface today).
export async function sendIntakeUpdateRequestToClient(params: {
  clientEmail: string;
  studioName: string;
  intakeUrl: string;
  // Per-event subject reference (tests/lib/email/email-subject-sweep.test.ts).
  intakeId: string;
}): Promise<EmailSendResult> {
  if (!params.clientEmail) {
    return { ok: false, error: "no_recipient", retryable: false };
  }
  const { subject, html, text } = buildIntakeRequestEmail({
    intakeReference: emailIntakeReference(params.intakeId),
    studioName: params.studioName,
    intakeUrl: params.intakeUrl,
  });
  return sendEmailSafely({ studioIdentity: { displayName: params.studioName, replyTo: null }, to: params.clientEmail, subject, html, text });
}

// Pinned Resend exposes its captured credential as a public readonly key;
// its constructor builds Authorization from THAT same capture. Account
// identity must come from the exact resolved SDK, never a second env capture.
const operationHash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
function operationRuntime(transport: NonNullable<ReturnType<typeof getResendTransport>>) {
  const fake = isE2eFakeResendEnabled();
  const actualSdk = transport instanceof Resend;
  const capturedKey = actualSdk ? transport.key : null;
  if (fake ? actualSdk : (!actualSdk || !capturedKey || capturedKey !== process.env.RESEND_API_KEY)) {
    throw new Error("email_operation_account_unbound");
  }
  const origin = getRequiredAppOrigin();
  return { origin, account: fake ? "resend:offline-fake" : `resend:${operationHash(capturedKey)}`,
    binding: operationHash(["0247-render-v1", FROM_ADDRESS, origin, fake, capturedKey,
      process.env.APPOINTMENT_SIGNING_SECRET, process.env.INTAKE_SIGNING_SECRET,
      process.env.HONE_E2E_FAKE_RESEND_MODE, process.env.HONE_E2E_FAKE_RESEND_DEFAULT_MODE]) };
}

type VisibilityRead = { data: unknown; error: { code?: string | null; message?: string | null } | null };
/** Visibility for the operation render. An undefined `address_visibility` column
 * (before any migration creates it) is the legacy default, "both" (address shown,
 * as addressVisibilityOf does for an absent value); every other failure or a
 * missing row hides the address: less disclosure, never more. */
export function resolveOperationAddressVisibility(read: VisibilityRead): unknown {
  if (read.error) return isMissingColumnError(read.error, "address_visibility") ? "both" : "booking_page";
  if (!read.data) return "booking_page";
  return (read.data as { address_visibility?: unknown }).address_visibility;
}

/** The portal switch is not in the sealed projection, so it is read separately, once, before the request is frozen. An absent column is
 * today's default (portal on, as the policy loader reads it); a missing row, any other read failure or a non-boolean value is CLOSED:
 * no link is better than a link the portal will refuse. */
export function resolveOperationPortalEnabled(read: VisibilityRead): boolean {
  if (read.error) return isMissingColumnError(read.error, "client_portal_enabled");
  if (!read.data || typeof read.data !== "object") return false;
  if (studioManagesAppointments(read.data)) return false;
  const v = (read.data as Record<string, unknown>).client_portal_enabled;
  return v === undefined ? true : v === true;
}

/** Whether the client-self-service links are withheld from an operation email. A studio that manages appointments itself withholds them, and so does one
 * whose policy cannot be read: an unreadable policy withdraws the links but never stops the reminder. A decision only; it returns no text from the read. */
export function resolveOperationStudioManaged(read: VisibilityRead): boolean {
  if (read.error) return true;
  if (!read.data) return true;
  return studioManagesAppointments(read.data as object);
}

/** Trusted renderer consumes ONLY the closed SQL projection, never a cron
 * joined row. This creates no dispatch permission; URL bytes are frozen once. */
export function buildAppointmentEmailOperationPayload(projection: EmailOperationRender, purpose: "reminder_24h" | "reminder_2h", appointmentId: string, addressVisibility: unknown, nameFields: ClientIdentityFields | undefined, portalEnabled: boolean, studioManaged = false): EmailPayload | null {
  const origin = getRequiredAppOrigin();
  const kind = purpose === "reminder_24h" ? "24h" : "2h";
  const intakeUrl = projection.intake ? generateIntakeLinkUrl(projection.intake.id, origin) : null;
  if ("kind" in projection) {
    if (projection.kind !== purpose || !intakeUrl) return null;
    const content = buildIntakeReminderEmail({ kind, studioName: projection.studioName,
      startsAt: new Date(projection.startsAt), timezone: projection.timezone, intakeUrl,
      bookingReference: emailBookingReference(appointmentId) });
    return { from: buildFromHeader(projection.studioName), to: projection.clientEmail, ...content };
  }
  const p = projection;
  const token = generateCancellationToken(p.appointment.id, new Date(p.appointment.starts_at));
  if (!token) return null;
  const content = (kind === "24h" ? build24hReminderEmail : build2hReminderEmail)({
    clientName: p.client.name, studioName: p.studio.name,
    // HON-50: address per visibility, as the legacy reminder renders it. The SQL
    // projection carries the raw address only, so visibility is read separately
    // and an unreadable value hides the address.
    studioAddress: appointmentEmailAddress({ address: p.studio.address, address_visibility: addressVisibility }),
    practitionerName: clientFacingPractitionerName(p.practitioner), // HON-48: never the email
    serviceName: p.service?.name ?? "Appointment", preCareInstructions: p.service?.pre_care_instructions ?? null,
    durationMinutes: p.appointment.duration_minutes, startsAt: new Date(p.appointment.starts_at), endsAt: new Date(p.appointment.ends_at),
    timezone: p.studio.timezone,
    // HON-47: the same self-service decision every other client email makes.
    ...selfServiceLinksFor(
      { client_cancellation_enabled: p.studio.client_cancellation_enabled ?? undefined, client_reschedule_enabled: p.studio.client_reschedule_enabled ?? undefined, studio_managed_appointments: studioManaged },
      { cancellationUrl: `${origin}/cancel/${token}`, rescheduleUrl: `${origin}/reschedule/${token}` },
    ),
    // The portal switch is not in the sealed projection, so the caller reads it (see resolveOperationPortalEnabled) and it is REQUIRED here:
    // a caller that forgets it fails to compile, rather than silently keeping a portal link that the portal will refuse.
    portalLoginUrl: p.studio.slug?.trim() ? portalLoginUrlForStudio({ slug: p.studio.slug.trim(), client_portal_enabled: portalEnabled }) : null,
    treatmentTimeLine: p.treatmentTime ? buildTreatmentTimeLine({ enabled: true, client: nameFields ?? { name: p.client.name }, context: p.treatmentTime }) : null,
    intakeUrl,
    bookingReference: emailBookingReference(appointmentId),
  });
  const identity = identityFor(p.studio);
  return { from: buildFromHeader(identity.displayName), to: p.client.email, ...content,
    ...(identity.replyTo ? { replyTo: identity.replyTo } : {}) };
}

/** Matching 0247 source caller. No legacy RPC fallback. Not rollout approval.
 * RPC JSON carries the render transiently; durable authority has epochs only.
 * The original frozen projection goes to BOTH authorize and late observation. */
export async function sendAppointmentReminderOperation(admin: SupabaseClient, studioId: string, appointmentId: string, purpose: "reminder_24h" | "reminder_2h") {
  const held = { kind: "held" as const };
  // An authoritative "no" from the database is a hold (skip, row handled). An RPC
  // that errored, threw or answered with something unreadable is NOT an answer:
  // the caller must retain the candidate and not count the run a success.
  const unavailable = { kind: "unavailable" as const };
  const readable = (data: unknown): boolean =>
    typeof data === "object" && data !== null && typeof (data as { kind?: unknown }).kind === "string";
  const rpc = async (name: string, args: Record<string, unknown>) => {
    try { return await admin.rpc(name, args); } catch { return { data: null, error: { message: "rpc_threw" } }; }
  };
  let authorizeUnavailable = false;
  try {
    const transport = getResendTransport(); if (!transport) return held;
    const runtime = operationRuntime(transport);
    const inspected = await rpc("inspect_appointment_email_operation", { p_studio_id: studioId, p_appointment_id: appointmentId, p_purpose: purpose });
    const authority = parseEmailOperationAuthority(inspected.data?.authority);
    if (inspected.error || !readable(inspected.data)) return unavailable;
    if (inspected.data.kind !== "eligible") return held;
    if (!authority) return unavailable;
    const prepared = await rpc("prepare_appointment_email_operation", { p_studio_id: studioId, p_appointment_id: appointmentId, p_purpose: purpose,
      p_provider_account: runtime.account, p_expected_authority: authority });
    if (prepared.error || !readable(prepared.data)) return unavailable;
    if (prepared.data.kind !== "prepared") return held;
    const p = prepared.data as Record<string, unknown>; const render = parseEmailOperationRender(p.render);
    const frozenAuthority = parseEmailOperationAuthority(p.authority);
    if (!render || !frozenAuthority || typeof p.operationId !== "string" || !p.operationId || typeof p.providerKey !== "string" || !p.providerKey || typeof p.leaseToken !== "string" || !p.leaseToken) return held;
    if (runtime.binding !== operationRuntime(transport).binding) return held;
    // Address visibility is not in the 0247 projection. Read it once, before the
    // request is frozen (the frozen bytes are what dispatch and the digest bind).
    // The column does not exist in any migration yet: that specific error is
    // today's legacy default ("both"). Any OTHER failure renders NO address.
    const addressVisibility = resolveOperationAddressVisibility(
      await admin.from("studios").select("address_visibility").eq("id", studioId).maybeSingle());
    // The portal switch is not in the projection either: read it once here, before the request is frozen. The column does not exist yet,
    // so today this is the missing-column default (on); once it exists, an owner who turned the portal off drops the portal link.
    const selfServiceRead = await admin.from("studios").select("*").eq("id", studioId).maybeSingle();
    const portalEnabled = resolveOperationPortalEnabled(selfServiceRead);
    // An unreadable policy withdraws links but does not stop appointment reminders.
    const studioManaged = resolveOperationStudioManaged(selfServiceRead);
    // HON-58: the treatment-time sentence names the client by the name they go by. The 0247 projection carries only the stored
    // name, so the preferred name is read here, once, before the request is frozen; a failed read leaves the stored name.
    const nameFields = "kind" in render ? undefined : await loadTreatmentTimeNameFields(admin, studioId, render.client.id, render.client.name);
    const intakeOnly = "kind" in render;
    if (intakeOnly ? p.composition !== "intake_only" : p.composition !== (render.intake ? "reminder_with_intake" : "reminder_only")) return held;
    let attemptNumber = 0; let projection: "current" | "superseded" | "unverified" | "unchanged" | undefined;
    // Installed Resend accepts the second idempotency option. The existing
    // minimal fake accepts one argument and safely ignores the second.
    const sendWithIdempotency: (payload: EmailPayload, options: Readonly<{ idempotencyKey: string }>) => Promise<unknown> = transport.emails.send.bind(transport.emails);
    const adapter = createProjectedEmailOperationDispatchAdapter({
      render: (original) => buildAppointmentEmailOperationPayload(original, purpose, appointmentId, addressVisibility, nameFields, portalEnabled, studioManaged),
      currentRuntimeBinding: () => operationRuntime(transport).binding,
      authorize: async (binding, original) => {
        const { data, error } = await rpc("authorize_appointment_email_operation", {
          p_operation_id: binding.operationId, p_lease_token: p.leaseToken, p_authority: binding.authority,
          p_provider_account: binding.providerAccount, p_provider_key: binding.providerKey,
          p_request_digest: binding.requestDigest, p_capability_digest: binding.capabilityDigest, p_expected_render: original,
        });
        if (error || !readable(data)) { authorizeUnavailable = true; return held; }
        if (data.kind !== "authorized" || !Number.isInteger(data.attemptNumber) || data.attemptNumber < 1 || data.attemptNumber > 3 || data.retryNotAfter !== null) return held;
        attemptNumber = data.attemptNumber;
        return { kind: "authorized", firstPossibleAttemptAt: data.firstPossibleAttemptAt, retryNotAfter: null };
      },
      observe: async (binding, capability, observation, original) => {
        const { data, error } = await admin.rpc("observe_appointment_email_operation", {
          p_operation_id: binding.operationId, p_original_lease: p.leaseToken, p_authority: binding.authority,
          p_provider_account: binding.providerAccount, p_provider_key: binding.providerKey,
          p_request_digest: binding.requestDigest, p_capability: capability, p_outcome: observation.kind,
          p_provider_message_id: observation.kind === "accepted" ? observation.messageId : null, p_original_render: original,
        });
        if (error || !["accepted_retained", "unknown_held", "refusal_recorded"].includes(data?.kind)) throw new Error("email_operation_observation_unconfirmed");
        projection = ["current", "superseded", "unverified", "unchanged"].includes(data.projection) ? data.projection : undefined;
      },
      send: (payload, options) => sendWithIdempotency(payload, options),
    });
    const request = adapter.freeze(render, { operationId: p.operationId, studioId, appointmentId, purpose, authority: frozenAuthority, providerAccount: runtime.account, providerKey: p.providerKey });
    if (!request) return held;
    const grant = await adapter.authorize(request); if (!grant) return authorizeUnavailable ? unavailable : held;
    const result = await adapter.dispatchAndSettle(request, grant);
    return result.kind === "held" ? held : { ...result, attemptNumber, projection, intakeId: render.intake?.id ?? null };
  } catch { return held; }
}
