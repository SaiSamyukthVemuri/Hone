import { createHash } from "node:crypto";
import type { ClientNotice } from "./client-notice";
import { clientFacingPractitionerName } from "@/lib/email/client-facing-practitioner-name";
import { Resend } from "resend";
import { createProjectedEmailOperationDispatchAdapter } from "./operation-dispatch";
import { classifyEmailOperationObservation, parseEmailOperationAuthority, parseEmailOperationRender, type EmailOperationRender } from "./operation-state";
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

function portalLoginUrlForStudio(
  studio: Pick<Studio, "slug"> & ClientSelfServiceStudioFlags,
): string | null {
  if (!clientSelfServicePolicyFromStudio(studio).portal) return null;
  const slug = studio.slug?.trim();
  if (!slug) return null;
  return `${getRequiredAppOrigin()}/portal/login?studio=${encodeURIComponent(slug)}`;
}

type AnyAppointment = Appointment;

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

function rebookUrlFor<T extends string | null | undefined>(
  studio: Studio,
  rebookUrl: T,
): T | undefined {
  return clientSelfServicePolicyFromStudio(studio).portal ? rebookUrl : undefined;
}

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
  | { ok: false; error: EmailSendFailure; retryable: boolean; definiteReminderRefusal?: true; definiteNoticeRefusal?: true; notice?: "closed" | "unavailable" };

const RESEND_TIMEOUT_MS = 15_000;

type EmailPayload = Parameters<
  NonNullable<ReturnType<typeof getResendTransport>>["emails"]["send"]
>[0];

type RawResendError = {
  statusCode?: number;
  name?: string;
  message?: string;
};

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
  if (
    err.name === "validation_error" ||
    err.name === "invalid_to_address" ||
    err.name === "missing_required_field"
  ) {
    return { error: "provider_rejected", retryable: false };
  }
  return { error: "unknown", retryable: true };
}

type EmailOptions = {
  to: string;
  subject: string;
  html: string;
  text: string;
  icsContent?: string;
  attachments?: ReadonlyArray<{ filename: string; content: Buffer }>;
  studioIdentity?: StudioEmailIdentity;
  timedReminder?: boolean;
  clientNotice?: ClientNotice;
};

export async function sendEmailSafely(opts: EmailOptions): Promise<EmailSendResult> {
  const { clientNotice, ...message } = opts;
  return clientNotice
    ? clientNotice.send(message.to, key => handoffEmail(message, key))
    : handoffEmail(message);
}

async function handoffEmail(opts: EmailOptions, noticeKey?: string): Promise<EmailSendResult> {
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
      error: opts.to ? "invalid_recipient" : "no_recipient",
      retryable: false,
    };
  }

  const payload: EmailPayload = {
    from: opts.studioIdentity
      ? buildFromHeader(opts.studioIdentity.displayName)
      : FROM_ADDRESS,
    to: opts.to,
    subject: opts.subject,
    html: opts.html,
    text: opts.text,
  };
  if (opts.studioIdentity?.replyTo) {
    payload.replyTo = opts.studioIdentity.replyTo;
  }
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
    const sendPromise = noticeKey
      ? transport.emails.send(payload, { idempotencyKey: noticeKey })
      : transport.emails.send(payload);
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
    if (opts.timedReminder) {
      const observed = classifyEmailOperationObservation({ kind: "reply", reply: result });
      if (observed.kind === "accepted") return { ok: true, messageId: observed.messageId };
      // Constraint: a 429 synthesized from an unreadable reply cannot prove a refusal.
      if (result.data === null && result.error?.statusCode === 429 && result.error.name === "rate_limit_exceeded") {
        return { ok: false, error: "provider_unavailable", retryable: true, definiteReminderRefusal: true };
      }
      if (result.data === null && observed.kind === "definite_refusal") {
        return { ok: false, error: "provider_rejected", retryable: false, definiteReminderRefusal: true };
      }
      return { ok: false, error: result.error ? classifyResendError(result.error).error : "unknown", retryable: false };
    }
    if (result.error) {
      const c = classifyResendError(result.error);
      if (noticeKey && result.data === null &&
          ((result.error.statusCode === 422 && result.error.name === "validation_error") ||
           (result.error.statusCode === 429 && result.error.name === "rate_limit_exceeded"))) {
        return { ok: false, ...c, definiteNoticeRefusal: true };
      }
      return { ok: false, error: c.error, retryable: c.retryable };
    }
    if (noticeKey && (typeof result.data?.id !== "string" || !result.data.id.trim())) {
      return { ok: false, error: "unknown", retryable: false };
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
    return { ok: false, error: "unknown", retryable: true };
  }
}

const EMAIL_LOG_TYPES = new Set([
  "confirmation", "reminder_24h", "reminder_2h", "no_show",
  "intake_reminder_7d", "intake_reminder_3d", "cancellation",
]);
function emailTypeForLog(value: unknown): string {
  return typeof value === "string" && EMAIL_LOG_TYPES.has(value) ? value : "unknown";
}
function emailAttemptForLog(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 3 ? value : null;
}

function logEmailDiagnostic(payload: string): void {
  try { safeLog.error(payload); } catch { }
}

export type EmailType =
  | "confirmation"
  | "reminder_24h"
  | "reminder_2h"
  | "no_show";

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

export type ClaimableEmailType =
  | "confirmation"
  | "reminder_24h"
  | "reminder_2h"
  | "intake_reminder_7d"
  | "intake_reminder_3d";

export async function claimEmailSend(
  admin: SupabaseClient,
  appointmentId: string,
  emailType: ClaimableEmailType,
): Promise<boolean> {
  return (await claimEmailSendOutcome(admin, appointmentId, emailType)) === "claimed";
}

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
  } catch { }
  try { console.error(JSON.stringify({ event: "claim_email_send_failed", timestamp: new Date().toISOString() })); } catch { }
  return "unavailable";
}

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

const EMAIL_GIVE_UP_ATTEMPT_THRESHOLD = 3;

export function logEmailFailure(opts: {
  appointmentId: string;
  emailType: EmailType | ClaimableEmailType | "cancellation";
  error: string;
  retryable: boolean;
  attemptNumber?: number;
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
  const isFinalAttempt =
    !opts.retryable ||
    (typeof opts.attemptNumber === "number" &&
      opts.attemptNumber >= EMAIL_GIVE_UP_ATTEMPT_THRESHOLD);
  if (!isFinalAttempt) return;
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
    }
  })();
}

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
  clientNotice?: ClientNotice;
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
  nameReader?: unknown;
  returningClientMatch?: boolean;
}): Promise<EmailSendResult> {
  if (!params.clientEmail) {
    return { ok: false, error: "no_recipient", retryable: false };
  }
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
    returningClientMatch: params.returningClientMatch === true,
    preCareInstructions: params.service?.pre_care_instructions ?? null,
    treatmentTimeLine: params.treatmentTimeLine,
    bookingReference: emailBookingReference(params.appointment.id),
  });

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
    clientNotice: params.clientNotice,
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
  referralSourceLabel: string | null;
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
  clientNotice?: ClientNotice;
  to: string;
  recipientName: string;
  clientName: string | null;
  studio: Studio;
  serviceName: string;
  durationMinutes: number;
  startsAt: Date;
  actorName: string | null;
  actorRole: CancellationActorRole;
  reason: string | null;
  isClient: boolean;
  rebookUrl?: string;
  appointmentId: string;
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
    clientNotice: params.isClient ? params.clientNotice : undefined,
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
  intakeUrl?: string | null;
};

export async function send24hReminderToClient(
  p: ReminderInput,
): Promise<EmailSendResult> {
  if (!p.clientEmail) {
    return { ok: false, error: "no_recipient", retryable: false };
  }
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
  return sendEmailSafely({ timedReminder: true, studioIdentity: identityFor(p.studio), to: p.clientEmail, subject, html, text });
}

export async function send2hReminderToClient(
  p: ReminderInput,
): Promise<EmailSendResult> {
  if (!p.clientEmail) {
    return { ok: false, error: "no_recipient", retryable: false };
  }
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
  return sendEmailSafely({ timedReminder: true, studioIdentity: identityFor(p.studio), to: p.clientEmail, subject, html, text });
}

export async function sendIntakeReminderToClient(p: {
  kind: IntakeReminderKind;
  clientEmail: string;
  studioName: string;
  startsAt: Date;
  timezone: string;
  intakeUrl: string;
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
  return sendEmailSafely({
    timedReminder: true,
    studioIdentity: { displayName: p.studioName, replyTo: null }, to: p.clientEmail, subject, html, text,
  });
}

export async function sendNoShowFollowupToClient(params: {
  clientName: string;
  clientEmail: string;
  studio: Studio;
  rebookUrl: string | null;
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
  appointmentId: string;
}): Promise<EmailSendResult> {
  if (!params.clientEmail) {
    return { ok: false, error: "no_recipient", retryable: false };
  }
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

export function postcareContactEmail(
  studio: Pick<Studio, "postcare_contact_email" | "owner_email">,
): string | null {
  return studioClientContactEmail(studio);
}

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

export async function sendIntakeUpdateRequestToClient(params: {
  clientEmail: string;
  studioName: string;
  intakeUrl: string;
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
export function resolveOperationAddressVisibility(read: VisibilityRead): unknown {
  if (read.error) return isMissingColumnError(read.error, "address_visibility") ? "both" : "booking_page";
  if (!read.data) return "booking_page";
  return (read.data as { address_visibility?: unknown }).address_visibility;
}

export function resolveOperationPortalEnabled(read: VisibilityRead): boolean {
  if (read.error) return isMissingColumnError(read.error, "client_portal_enabled");
  if (!read.data || typeof read.data !== "object") return false;
  if (studioManagesAppointments(read.data)) return false;
  const v = (read.data as Record<string, unknown>).client_portal_enabled;
  return v === undefined ? true : v === true;
}

export function resolveOperationStudioManaged(read: VisibilityRead): boolean {
  if (read.error) return true;
  if (!read.data) return true;
  return studioManagesAppointments(read.data as object);
}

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
    studioAddress: appointmentEmailAddress({ address: p.studio.address, address_visibility: addressVisibility }),
    practitionerName: clientFacingPractitionerName(p.practitioner),
    serviceName: p.service?.name ?? "Appointment", preCareInstructions: p.service?.pre_care_instructions ?? null,
    durationMinutes: p.appointment.duration_minutes, startsAt: new Date(p.appointment.starts_at), endsAt: new Date(p.appointment.ends_at),
    timezone: p.studio.timezone,
    ...selfServiceLinksFor(
      { client_cancellation_enabled: p.studio.client_cancellation_enabled ?? undefined, client_reschedule_enabled: p.studio.client_reschedule_enabled ?? undefined, studio_managed_appointments: studioManaged },
      { cancellationUrl: `${origin}/cancel/${token}`, rescheduleUrl: `${origin}/reschedule/${token}` },
    ),
    portalLoginUrl: p.studio.slug?.trim() ? portalLoginUrlForStudio({ slug: p.studio.slug.trim(), client_portal_enabled: portalEnabled }) : null,
    treatmentTimeLine: p.treatmentTime ? buildTreatmentTimeLine({ enabled: true, client: nameFields ?? { name: p.client.name }, context: p.treatmentTime }) : null,
    intakeUrl,
    bookingReference: emailBookingReference(appointmentId),
  });
  const identity = identityFor(p.studio);
  return { from: buildFromHeader(identity.displayName), to: p.client.email, ...content,
    ...(identity.replyTo ? { replyTo: identity.replyTo } : {}) };
}

export async function sendAppointmentReminderOperation(admin: SupabaseClient, studioId: string, appointmentId: string, purpose: "reminder_24h" | "reminder_2h") {
  const held = { kind: "held" as const };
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
    const addressVisibility = resolveOperationAddressVisibility(
      await admin.from("studios").select("address_visibility").eq("id", studioId).maybeSingle());
    const selfServiceRead = await admin.from("studios").select("*").eq("id", studioId).maybeSingle();
    const portalEnabled = resolveOperationPortalEnabled(selfServiceRead);
    const studioManaged = resolveOperationStudioManaged(selfServiceRead);
    const nameFields = "kind" in render ? undefined : await loadTreatmentTimeNameFields(admin, studioId, render.client.id, render.client.name);
    const intakeOnly = "kind" in render;
    if (intakeOnly ? p.composition !== "intake_only" : p.composition !== (render.intake ? "reminder_with_intake" : "reminder_only")) return held;
    let attemptNumber = 0; let projection: "current" | "superseded" | "unverified" | "unchanged" | undefined;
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
