import { getRequiredAppOrigin } from "@/lib/app-origin";
import { APPOINTMENT_SMS_CONSENT_VERSION, appointmentSmsConsentWording } from "./appointment-sms-copy";
import { SMS_CONSENT_PURPOSES } from "./consent-ledger";
import type { recordSmsConsent } from "./consent-ledger-store";
import { generateSmsConsentRequestToken, SMS_CONSENT_REQUEST_TTL_DAYS, verifySmsConsentRequestToken } from "./consent-request-token";
import { normalizePhoneForSms } from "./phone";
import { optOutConsentCannotUndo, readClientTextConsentState, type ClientTextConsentState } from "./client-consent-state";
import { resolveStudioSmsName } from "./studio-display-name";

// HON-93 (OPS decision, 6 Dec 2026): renewing text consent after the wording changed (v2 named Hone as the sender; v3 names the studio).
//   * The PRACTITIONER requests: issueSmsConsentRequest emails the client a signed, expiring link. It writes nothing; it cannot record
//     consent, and nothing in the studio's session can (tests/security/sms-consent-writer-guard.test.ts).
//   * The CLIENT agrees: confirmSmsConsentRequest records the CURRENT wording, its version and source practitioner_requested through
//     record_sms_consent (0426), only on the client's own ticked box, and only for the number still on file when the link was sent.
// Every function takes its database and side effects as arguments, so the rules are tested without a framework.

type Db = { from(table: string): unknown };
type Chain = {
  select(c: string): Chain;
  eq(c: string, v: unknown): Chain;
  maybeSingle(): PromiseLike<{ data: unknown; error: unknown }>;
};
const q = (db: Db, table: string) => db.from(table) as Chain;

type StudioRow = { id: string; name?: string | null; postcare_contact_email?: string | null; owner_email?: string | null };
type ClientRow = {
  id: string;
  studio_id: string;
  email: string | null;
  phone: string | null;
  archived_at: string | null;
  sms_opted_out_at: string | null;
  sms_opt_out_source: string | null;
};

async function readClient(db: Db, studioId: string, clientId: string): Promise<ClientRow | null> {
  const { data, error } = await q(db, "clients")
    .select("id, studio_id, email, phone, archived_at, sms_opted_out_at, sms_opt_out_source")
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

/** The email the client receives. Names the studio as the one asking; Hone appears only as the booking software. */
export function smsConsentRequestEmail(studioName: string, link: string): { subject: string; text: string; html: string } {
  const subject = `${studioName} asks: may they text you about your appointments?`;
  const lines = [
    `${studioName} would like to send you appointment confirmations and reminders by text message.`,
    "The wording of their texting agreement has changed, so they are asking you to agree again before any more texts are sent.",
    `Open this link to read the wording and agree: ${link}`,
    `Nothing changes unless you agree. Until then, appointment messages come by email. The link expires in ${SMS_CONSENT_REQUEST_TTL_DAYS} days.`,
    `Sent by ${studioName} using Hone, their booking software.`,
  ];
  const html = lines
    .map((l) => (l.includes(link) ? `<p>Open <a href="${escapeHtml(link)}">this link</a> to read the wording and agree.</p>` : `<p>${escapeHtml(l)}</p>`))
    .join("");
  return { subject, text: lines.join("\n\n"), html };
}

export async function issueSmsConsentRequest(
  db: Db,
  args: {
    studio: StudioRow;
    clientId: string;
    now: Date;
    send: SendEmail;
    /** The chart card's own check; injectable for tests only. */
    state?: (c: ClientRow) => Promise<ClientTextConsentState>;
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const c = await readClient(db, args.studio.id, args.clientId);
  if (!c) return { ok: false, error: "Client not found in your studio." };
  // Privacy addendum C.2 item 2: the SERVER enforces what the card shows. Only a client whose texts are paused for want of a current
  // agreement, with no standing STOP (a STOP outranks both states, so it yields null), may be sent "the wording has changed, agree again".
  // A practitioner's withdrawal is terminal: no agreement lifts it, so there is nothing to request (Codex P2 4818625810).
  if (optOutConsentCannotUndo(c)) {
    return { ok: false, error: "This client's texts are not waiting for a renewed agreement, so there is nothing to request." };
  }
  const state = args.state ?? ((c) => readClientTextConsentState(db as never, args.studio.id, c));
  const s = await state(c);
  if (s !== "needs_renewed_consent" && s !== "needs_fresh_consent") {
    return { ok: false, error: "This client's texts are not waiting for a renewed agreement, so there is nothing to request." };
  }
  const email = (c.email ?? "").trim();
  if (!email) return { ok: false, error: "This client has no email on file. Add one to send the request." };
  const phone = normalizePhoneForSms(c.phone);
  if (!phone) return { ok: false, error: "This client has no mobile number that can receive texts." };
  const token = generateSmsConsentRequestToken({ studioId: args.studio.id, clientId: c.id, phoneE164: phone, issuedAt: args.now });
  // The name the client will see on the texts (Codex P2 4819041517): the owner-confirmed texting name, else the studio's name.
  const name = await resolveStudioSmsName(db, args.studio);
  const message = smsConsentRequestEmail(name, `${getRequiredAppOrigin()}/text-consent/${token}`);
  const contact = (args.studio.postcare_contact_email ?? "").trim() || null;
  const sent = await args.send({ to: email, ...message, studioIdentity: { displayName: name, replyTo: contact } });
  return sent.ok ? { ok: true } : { ok: false, error: "The request email could not be sent. Please try again." };
}

export type LoadedSmsConsentRequest =
  | { ok: true; studioId: string; clientId: string; studioDisplayName: string; maskedPhone: string }
  | { ok: false };
type Resolved = { ok: true; studioId: string; clientId: string; studioDisplayName: string; maskedPhone: string; phone: string } | { ok: false };

/** Everything the confirm page needs (never the full number), for a valid link whose number is still on file. A dead link names no studio. */
export async function loadSmsConsentRequest(db: Db, token: string, now: Date): Promise<LoadedSmsConsentRequest> {
  const r = await resolveRequest(db, token, now);
  if (!r.ok) return { ok: false };
  return { ok: true, studioId: r.studioId, clientId: r.clientId, studioDisplayName: r.studioDisplayName, maskedPhone: r.maskedPhone };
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
    // The page shows, and the confirm records, the same name the texts carry.
    studioDisplayName: await resolveStudioSmsName(db, { id: v.studioId, name: (studio as StudioRow).name }),
    maskedPhone: `ending in ${phone.slice(-4)}`,
    phone,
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
  // The page must have shown the wording this server stores; a page from an earlier release records nothing.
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
  return { ok: true };
}
