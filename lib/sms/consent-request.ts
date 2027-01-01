import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import {
  APPOINTMENT_SMS_CONSENT_VERSION,
  APPOINTMENT_SMS_CONSENT_VERSION_V2,
  smsConsentShown,
  smsConsentWording,
  type SmsConsentText,
} from "./appointment-sms-copy";
import { optOutConsentCannotUndo, readClientRenewal } from "./client-consent-state";
import { clientAppointmentText, confirmedPilotName } from "./client-sms-availability";
import { generateSmsConsentRequestToken, SMS_CONSENT_REQUEST_TTL_DAYS, verifySmsConsentRequestToken } from "./consent-request-token";
import { confirmPersonalRenewal } from "./personal-renewal";
import { normalizePhoneForSms } from "./phone";
import { smsWordingShown } from "./shared-number-hold";
import { resolveStudioSmsName } from "./studio-display-name";

type StudioRow = {
  id: string;
  name?: string | null;
  postcare_contact_email?: string | null;
};
type ClientRow = {
  id: string;
  studio_id: string;
  email: string | null;
  phone: string | null;
  archived_at: string | null;
  sms_consent_at?: string | null;
  sms_opted_out_at: string | null;
  sms_opt_out_source: string | null;
};

async function readClient(db: SupabaseClient, studioId: string, clientId: string): Promise<ClientRow | null> {
  const { data, error } = await db.from("clients")
    .select("id, studio_id, email, phone, archived_at, sms_consent_at, sms_opted_out_at, sms_opt_out_source")
    .eq("id", clientId)
    .eq("studio_id", studioId)
    .maybeSingle();
  if (error || !data || data.id !== clientId || data.studio_id !== studioId || data.archived_at !== null) return null;
  return data;
}

async function currentRequest(db: SupabaseClient, studio: StudioRow, client: ClientRow) {
  const renewal = await readClientRenewal(db, studio.id, client);
  if (!renewal?.email) return null;
  const studioDisplayName = renewal.availability === "ordinary"
    ? await resolveStudioSmsName(db, studio) : await confirmedPilotName(db, studio.id);
  if (!studioDisplayName) return null;
  const { consent: original, offered, held } = await smsWordingShown(db, studio.id, studioDisplayName);
  const consent = clientAppointmentText(original, renewal.availability, studioDisplayName);
  const version = renewal.sender.account.owner === "legacy" ? APPOINTMENT_SMS_CONSENT_VERSION_V2 : APPOINTMENT_SMS_CONSENT_VERSION;
  if (!offered || !consent || original.version !== version) return null;
  return {
    studioDisplayName,
    held,
    state: renewal.state,
    binding: {
      email: renewal.email,
      phoneE164: renewal.phone,
      revision: renewal.revision,
      sender: renewal.sender.senderE164,
      wording: consent,
    },
  };
}

export type SendEmail = (m: {
  to: string;
  subject: string;
  html: string;
  text: string;
  studioIdentity?: { displayName: string | null; replyTo: string | null };
}) => Promise<{ ok: boolean }>;

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export type SmsConsentRequestEmailKind = "renewal" | "fresh";

export function smsConsentRequestEmail(
  studioName: string,
  link: string,
  kind: SmsConsentRequestEmailKind = "fresh",
  availability?: string,
): { subject: string; text: string; html: string } {
  const subject = `${studioName} asks: may they text you about your appointments?`;
  const expires = `The link expires in ${SMS_CONSENT_REQUEST_TTL_DAYS} days.`;
  const lines = [
    availability
      ? `${studioName} would like to send you appointment texts. ${availability}`
      : `${studioName} would like to send you appointment confirmations and reminders by text message.`,
    kind === "fresh"
      ? "They need your agreement to text you under their current wording before any more texts are sent."
      : "The wording of their texting agreement has changed, so they are asking you to agree again before any more texts are sent.",
    `Open this link to read the wording and agree: ${link}`,
    `Nothing changes unless you agree. Until then, appointment messages come by email. ${expires}`,
    `Sent by ${studioName} using Hone, their booking software.`,
  ];
  const html = lines
    .map((l) => (l.includes(link) ? `<p>Open <a href="${escapeHtml(link)}">this link</a> to read the wording and agree.</p>` : `<p>${escapeHtml(l)}</p>`))
    .join("");
  return { subject, text: lines.join("\n\n"), html };
}

export type SmsConsentRequestRefusal =
  | "inactive"
  | "rate_limited"
  | "client_not_found"
  | "practitioner_withdrawn"
  | "not_waiting"
  | "no_email"
  | "no_phone"
  | "send_failed";

export function logSmsConsentRequestRefused(e: { studioId: string; clientId: string; requesterId: string | null; reason: SmsConsentRequestRefusal; now: Date }) {
  console.log(
    JSON.stringify({ event: "sms_consent_request_refused", studioId: e.studioId, clientId: e.clientId, requesterId: e.requesterId, reason: e.reason, timestamp: e.now.toISOString() }),
  );
}

export async function issueSmsConsentRequest(
  db: SupabaseClient,
  args: { studio: StudioRow; clientId: string; now: Date; send: SendEmail; requesterId: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const audit = { studioId: args.studio.id, clientId: args.clientId, requesterId: args.requesterId };
  const refuse = (reason: SmsConsentRequestRefusal, error: string) => {
    logSmsConsentRequestRefused({ ...audit, reason, now: args.now });
    return { ok: false as const, error };
  };
  if (!args.requesterId) return refuse("inactive", "Inactive practitioners cannot send requests.");
  const unavailable = "This client's texts are not waiting for a renewed agreement, so there is nothing to request.";
  try {
    const client = await readClient(db, args.studio.id, args.clientId);
    if (!client) return refuse("client_not_found", "Client not found in your studio.");
    if (optOutConsentCannotUndo(client)) return refuse("practitioner_withdrawn", unavailable);
    if (!client.sms_consent_at) return refuse("not_waiting", "This client has no previous text agreement to renew.");
    if (!client.email?.trim()) return refuse("no_email", "This client has no email on file. Add one to send the request.");
    if (!normalizePhoneForSms(client.phone)) return refuse("no_phone", "This client has no mobile number that can receive texts.");
    const request = await currentRequest(db, args.studio, client);
    if (!request) return refuse("not_waiting", unavailable);
    const token = generateSmsConsentRequestToken({ ...audit, ...request.binding, issuedAt: args.now });
    const kind = request.state === "needs_fresh_consent" ? "fresh" : "renewal";
    const message = smsConsentRequestEmail(
      request.studioDisplayName, `${getRequiredAppOrigin()}/text-consent/${token}`, kind, request.binding.wording.availability,
    );
    const contact = (args.studio.postcare_contact_email ?? "").trim() || null;
    const sent = await args.send({ to: request.binding.email, ...message, studioIdentity: { displayName: request.studioDisplayName, replyTo: contact } });
    if (sent.ok === true) {
      console.log(JSON.stringify({ event: "sms_consent_request_sent", ...audit, timestamp: args.now.toISOString() }));
      return { ok: true };
    }
  } catch {
    // Security: Provider and database errors can expose the address or signed link.
  }
  return refuse("send_failed", "The request email could not be sent. Please try again.");
}

export type LoadedSmsConsentRequest =
  | { ok: true; studioId: string; studioDisplayName: string; maskedPhone: string; text: SmsConsentText; held: boolean }
  | { ok: false };

export async function loadSmsConsentRequest(db: SupabaseClient, token: string, now: Date): Promise<LoadedSmsConsentRequest> {
  const request = await resolveRequest(db, token, now);
  if (!request) return { ok: false };
  return {
    ok: true,
    studioId: request.studioId,
    studioDisplayName: request.studioDisplayName,
    maskedPhone: `ending in ${request.binding.phoneE164.slice(-4)}`,
    text: request.binding.wording,
    held: request.held,
  };
}

async function resolveRequest(db: SupabaseClient, token: string, now: Date) {
  const verified = verifySmsConsentRequestToken(token, now);
  if (!verified.ok) return null;
  const { studioId, clientId, requesterId } = verified;
  try {
    const client = await readClient(db, studioId, clientId);
    if (!client) return null;
    const { data: studio, error } = await db.from("studios").select("id, name").eq("id", studioId).maybeSingle();
    if (error || studio?.id !== studioId) return null;
    const request = await currentRequest(db, studio, client);
    if (!request || !verified.matches(request.binding)) return null;
    return { ...request, studioId, clientId, requesterId };
  } catch {
    return null;
  }
}

export async function confirmSmsConsentRequest(
  db: SupabaseClient,
  token: string,
  input: { ticked: boolean; shown: unknown },
  now: Date,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (input.ticked !== true) return { ok: false, error: "Tick the box to agree, or close this page to leave things as they are." };
  const request = await resolveRequest(db, token, now);
  if (!request) return { ok: false, error: "This link can't be used any more. Ask your studio to send a new one." };
  const { studioId, clientId, requesterId, binding } = request;
  if (input.shown !== smsConsentShown(binding.wording)) return { ok: false, error: "This page is out of date. Reload it and try again." };
  const recorded = await confirmPersonalRenewal(db, {
    studioId,
    clientId,
    phone: binding.phoneE164,
    email: binding.email,
    revision: binding.revision,
    wordingText: smsConsentWording(binding.wording),
    wordingVersion: binding.wording.version,
    source: "practitioner_requested",
    sessionId: null,
  });
  if (!recorded) return { ok: false, error: "We couldn't record that. Please try again, or ask your studio for a new link." };
  console.log(JSON.stringify({ event: "sms_consent_request_confirmed", studioId, clientId, requesterId, timestamp: now.toISOString() }));
  return { ok: true };
}
