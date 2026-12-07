import { getRequiredAppOrigin } from "@/lib/app-origin";
import { APPOINTMENT_SMS_CONSENT_VERSION, appointmentSmsConsentWording } from "./appointment-sms-copy";
import { SMS_CONSENT_PURPOSES } from "./consent-ledger";
import type { recordSmsConsent } from "./consent-ledger-store";
import { generateSmsConsentRequestToken, SMS_CONSENT_REQUEST_TTL_DAYS, verifySmsConsentRequestToken } from "./consent-request-token";
import { normalizePhoneForSms } from "./phone";
import { optOutConsentCannotUndo, readClientTextConsent, readClientTextConsentState, type ClientTextConsentState } from "./client-consent-state";
import { formatGraceLastDay } from "./legacy-grace-format";
import { resolveStudioSmsName } from "./studio-display-name";


type Db = { from(table: string): unknown };
type Chain = {
  select(c: string): Chain;
  eq(c: string, v: unknown): Chain;
  maybeSingle(): PromiseLike<{ data: unknown; error: unknown }>;
};
const q = (db: Db, table: string) => db.from(table) as Chain;

type StudioRow = {
  id: string;
  name?: string | null;
  postcare_contact_email?: string | null;
  owner_email?: string | null;
  timezone?: string | null;
  send_confirmation_sms?: boolean | null;
  send_24h_sms_reminders?: boolean | null;
  send_2h_sms_reminders?: boolean | null;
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

async function readClient(db: Db, studioId: string, clientId: string): Promise<ClientRow | null> {
  const { data, error } = await q(db, "clients")
    .select("id, studio_id, email, phone, archived_at, sms_consent_at, sms_opted_out_at, sms_opt_out_source")
    .eq("id", clientId)
    .eq("studio_id", studioId)
    .maybeSingle();
  if (error || !data) return null;
  const c = data as ClientRow;
  return c.archived_at ? null : c;
}

export type SendEmail = (m: {
  to: string;
  subject: string;
  html: string;
  text: string;
  studioIdentity?: { displayName: string | null; replyTo: string | null };
}) => Promise<{ ok: boolean }>;

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export type SmsConsentRequestEmailKind = "renewal" | "fresh" | "grace";

export function smsConsentRequestEmail(
  studioName: string,
  link: string,
  kind: SmsConsentRequestEmailKind = "renewal",
): { subject: string; text: string; html: string } {
  const subject = `${studioName} asks: may they text you about your appointments?`;
  const expires = `The link expires in ${SMS_CONSENT_REQUEST_TTL_DAYS} days.`;
  const lines = [
    `${studioName} would like to send you appointment confirmations and reminders by text message.`,
    kind === "grace"
      ? "They need your agreement to text you under their current wording."
      : kind === "fresh"
        ? "They need your agreement to text you under their current wording before any more texts are sent."
        : "The wording of their texting agreement has changed, so they are asking you to agree again before any more texts are sent.",
    `Open this link to read the wording and agree: ${link}`,
    kind === "grace"
      ? `Your appointment texts continue for a limited time. Nothing changes unless you agree. ${expires}`
      : `Nothing changes unless you agree. Until then, appointment messages come by email. ${expires}`,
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
  db: Db,
  args: {
    studio: StudioRow;
    clientId: string;
    now: Date;
    send: SendEmail;
    requesterId?: string | null;
    state?: (c: ClientRow) => Promise<ClientTextConsentState>;
    grace?: (c: ClientRow) => Promise<boolean>;
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const refuse = (reason: SmsConsentRequestRefusal, error: string) => {
    logSmsConsentRequestRefused({ studioId: args.studio.id, clientId: args.clientId, requesterId: args.requesterId ?? null, reason, now: args.now });
    return { ok: false as const, error };
  };
  const c = await readClient(db, args.studio.id, args.clientId);
  if (!c) return refuse("client_not_found", "Client not found in your studio.");
  if (optOutConsentCannotUndo(c)) {
    return refuse("practitioner_withdrawn", "This client's texts are not waiting for a renewed agreement, so there is nothing to request.");
  }
  const state = args.state ?? ((c) => readClientTextConsentState(db as never, args.studio.id, c));
  const s = await state(c);
  if (s !== "needs_renewed_consent" && s !== "needs_fresh_consent") {
    return refuse("not_waiting", "This client's texts are not waiting for a renewed agreement, so there is nothing to request.");
  }
  const email = (c.email ?? "").trim();
  if (!email) return refuse("no_email", "This client has no email on file. Add one to send the request.");
  const phone = normalizePhoneForSms(c.phone);
  if (!phone) return refuse("no_phone", "This client has no mobile number that can receive texts.");
  const token = generateSmsConsentRequestToken({
    studioId: args.studio.id,
    clientId: c.id,
    phoneE164: phone,
    issuedAt: args.now,
    requesterId: args.requesterId ?? null,
  });
  const grace = args.grace ?? (async (c: ClientRow) => (await readClientTextConsent(db as never, gateStudio(args.studio), c)).graceUntil !== null);
  let onGrace = false;
  try {
    onGrace = await grace(c);
  } catch {
    onGrace = false;
  }
  const kind: SmsConsentRequestEmailKind = onGrace ? "grace" : s === "needs_fresh_consent" ? "fresh" : "renewal";
  const name = await resolveStudioSmsName(db, args.studio);
  const message = smsConsentRequestEmail(name, `${getRequiredAppOrigin()}/text-consent/${token}`, kind);
  const contact = (args.studio.postcare_contact_email ?? "").trim() || null;
  const sent = await args.send({ to: email, ...message, studioIdentity: { displayName: name, replyTo: contact } });
  if (!sent.ok) return refuse("send_failed", "The request email could not be sent. Please try again.");
  console.log(
    JSON.stringify({ event: "sms_consent_request_sent", studioId: args.studio.id, clientId: c.id, requesterId: args.requesterId ?? null, timestamp: args.now.toISOString() }),
  );
  return { ok: true };
}

export type LoadedSmsConsentRequest =
  | { ok: true; studioId: string; clientId: string; studioDisplayName: string; maskedPhone: string; graceLastDay: string | null }
  | { ok: false };
type Resolved =
  | {
      ok: true;
      studioId: string;
      clientId: string;
      requesterId: string | null;
      studioDisplayName: string;
      maskedPhone: string;
      phone: string;
      studio: StudioRow;
      client: ClientRow;
    }
  | { ok: false };

const gateStudio = (s: StudioRow) => ({
  id: s.id,
  send_confirmation_sms: s.send_confirmation_sms === true,
  send_24h_sms_reminders: s.send_24h_sms_reminders === true,
  send_2h_sms_reminders: s.send_2h_sms_reminders === true,
});

type GraceReader = (studio: StudioRow, c: ClientRow) => Promise<Date | null>;

export async function loadSmsConsentRequest(
  db: Db,
  token: string,
  now: Date,
  grace: GraceReader = async (studio, c) => (await readClientTextConsent(db as never, gateStudio(studio), c)).graceUntil,
): Promise<LoadedSmsConsentRequest> {
  const r = await resolveRequest(db, token, now);
  if (!r.ok) return { ok: false };
  let graceUntil: Date | null = null;
  try {
    graceUntil = await grace(r.studio, r.client);
  } catch {
    graceUntil = null;
  }
  const graceLastDay = graceUntil ? formatGraceLastDay(graceUntil, r.studio.timezone || "UTC") : null;
  return { ok: true, studioId: r.studioId, clientId: r.clientId, studioDisplayName: r.studioDisplayName, maskedPhone: r.maskedPhone, graceLastDay };
}

async function resolveRequest(db: Db, token: string, now: Date): Promise<Resolved> {
  const v = verifySmsConsentRequestToken(token, now);
  if (!v.ok) return { ok: false };
  const c = await readClient(db, v.studioId, v.clientId);
  const phone = c ? normalizePhoneForSms(c.phone) : null;
  if (!c || !phone || !v.phoneMatches(phone)) return { ok: false };
  const { data: studio, error } = await q(db, "studios").select("*").eq("id", v.studioId).maybeSingle();
  if (error || !studio) return { ok: false };
  return {
    ok: true,
    studioId: v.studioId,
    clientId: v.clientId,
    requesterId: v.requesterId,
    studioDisplayName: await resolveStudioSmsName(db, { id: v.studioId, name: (studio as StudioRow).name }),
    maskedPhone: `ending in ${phone.slice(-4)}`,
    phone,
    studio: studio as StudioRow,
    client: c,
  };
}

export async function confirmSmsConsentRequest(
  db: Db,
  token: string,
  input: { ticked: boolean; renderedVersion: unknown },
  now: Date,
  record: typeof recordSmsConsent,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!input.ticked) return { ok: false, error: "Tick the box to agree, or close this page to leave things as they are." };
  if (input.renderedVersion !== APPOINTMENT_SMS_CONSENT_VERSION) {
    return { ok: false, error: "This page is out of date. Reload it and try again." };
  }
  const loaded = await resolveRequest(db, token, now);
  if (!loaded.ok) return { ok: false, error: "This link can't be used any more. Ask your studio to send a new one." };
  const r = await record(db as never, {
    studioId: loaded.studioId,
    clientId: loaded.clientId,
    agreedPhone: loaded.phone,
    purposes: SMS_CONSENT_PURPOSES,
    wordingText: appointmentSmsConsentWording(loaded.studioDisplayName),
    wordingVersion: APPOINTMENT_SMS_CONSENT_VERSION,
    source: "practitioner_requested",
  });
  if (!r.ok || r.rows === 0) return { ok: false, error: "We couldn't record that. Please try again, or ask your studio for a new link." };
  console.log(
    JSON.stringify({ event: "sms_consent_request_confirmed", studioId: loaded.studioId, clientId: loaded.clientId, requesterId: loaded.requesterId, timestamp: now.toISOString() }),
  );
  return { ok: true };
}
