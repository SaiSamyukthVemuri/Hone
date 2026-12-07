import { getRequiredAppOrigin } from "@/lib/app-origin";
import { APPOINTMENT_SMS_CONSENT_VERSION, appointmentSmsConsentWording } from "./appointment-sms-copy";
import { SMS_CONSENT_PURPOSES } from "./consent-ledger";
import type { recordSmsConsent } from "./consent-ledger-store";
import { generateSmsConsentRequestToken, SMS_CONSENT_REQUEST_TTL_DAYS, verifySmsConsentRequestToken } from "./consent-request-token";
import { normalizePhoneForSms } from "./phone";
import { optOutConsentCannotUndo, readClientTextConsent, readClientTextConsentState, type ClientTextConsentState } from "./client-consent-state";
import { formatGraceLastDay } from "./legacy-grace-format";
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

/**
 * Which email a client gets, judged per client when it is sent (Sam, 6 Dec 2026; release pack §1e item 3):
 *   - "renewal": agreed to an earlier RECORDED wording, texts paused. The shipped wording.
 *   - "fresh": consent with no recorded wording, texts paused. Never says the wording "has changed": none was ever recorded.
 *   - "grace": the ONE shared whole send gate (lib/sms/appointment-whole-gate.ts) sends one of this client's appointment texts as a
 *     legacy-consent grace send right now. Privacy's lines 2 and 4 (addendum P.3): texts continue for a limited time, with NO date, since a
 *     STOP, a pause or an early end can make a date untrue before the email is read. Only the page shows the date, checked when opened.
 * A STOP, switches off, a pause, an archived client, the allowlist or a closed window never yields "grace", so none is promised texts.
 */
export type SmsConsentRequestEmailKind = "renewal" | "fresh" | "grace";

/** The email the client receives. Names the studio as the one asking; Hone appears only as the booking software. */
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

/** Why a consent request was refused: a CLOSED set, so a log line can never carry free text. */
export type SmsConsentRequestRefusal =
  | "inactive"
  | "rate_limited"
  | "client_not_found"
  | "practitioner_withdrawn"
  | "not_waiting"
  | "no_email"
  | "no_phone"
  | "send_failed";

/** Who tried and why it was refused (Privacy addendum P.4): ids and a reason code only, never a name, an email address or a number. */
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
    /** The practitioner asking: recorded with each request sent (Sam, 6 Dec 2026: record the requester). */
    requesterId?: string | null;
    /** The chart card's own check; injectable for tests only. */
    state?: (c: ClientRow) => Promise<ClientTextConsentState>;
    /** Whether the shared whole send gate sends one of this client's appointment texts as a grace send now; injectable for tests only. */
    grace?: (c: ClientRow) => Promise<boolean>;
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const refuse = (reason: SmsConsentRequestRefusal, error: string) => {
    logSmsConsentRequestRefused({ studioId: args.studio.id, clientId: args.clientId, requesterId: args.requesterId ?? null, reason, now: args.now });
    return { ok: false as const, error };
  };
  const c = await readClient(db, args.studio.id, args.clientId);
  if (!c) return refuse("client_not_found", "Client not found in your studio.");
  // Privacy addendum C.2 item 2: the SERVER enforces what the card shows. Only a client whose texts are paused for want of a current
  // agreement, with no standing STOP (a STOP outranks both states, so it yields null), may be sent "the wording has changed, agree again".
  // A practitioner's withdrawal is terminal: no agreement lifts it, so there is nothing to request (Codex P2 4818625810).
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
  // The wording is chosen per client at send time from the actual sending eligibility: the chart's whole-gate check, with the studio's
  // own switches. A failed read promises nothing.
  const grace = args.grace ?? (async (c: ClientRow) => (await readClientTextConsent(db as never, gateStudio(args.studio), c)).graceUntil !== null);
  let onGrace = false;
  try {
    onGrace = await grace(c);
  } catch {
    onGrace = false;
  }
  const kind: SmsConsentRequestEmailKind = onGrace ? "grace" : s === "needs_fresh_consent" ? "fresh" : "renewal";
  // The name the client will see on the texts (Codex P2 4819041517): the owner-confirmed texting name, else the studio's name.
  const name = await resolveStudioSmsName(db, args.studio);
  const message = smsConsentRequestEmail(name, `${getRequiredAppOrigin()}/text-consent/${token}`, kind);
  const contact = (args.studio.postcare_contact_email ?? "").trim() || null;
  const sent = await args.send({ to: email, ...message, studioIdentity: { displayName: name, replyTo: contact } });
  if (!sent.ok) return refuse("send_failed", "The request email could not be sent. Please try again.");
  // Who asked, for each request sent: ids only, never the email address or the number.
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

/** The studio's three switches as the send gate reads them: only a real true sends. */
const gateStudio = (s: StudioRow) => ({
  id: s.id,
  send_confirmation_sms: s.send_confirmation_sms === true,
  send_24h_sms_reminders: s.send_24h_sms_reminders === true,
  send_2h_sms_reminders: s.send_2h_sms_reminders === true,
});

/** The grace end for this client right now, or null: the chart's whole-gate check (lib/sms/client-consent-state.ts). */
type GraceReader = (studio: StudioRow, c: ClientRow) => Promise<Date | null>;

/**
 * Everything the confirm page needs (never the full number), for a valid link whose number is still on file. A dead link names no studio.
 * While the client is on the legacy-consent grace AT THE MOMENT THE PAGE IS OPENED, it carries the grace's last day (Sam, 6 Dec 2026: the
 * exact expiry is visible on every grace surface), checked through the same whole send gate as the chart, so a STOP, a pause or an ended
 * grace shows no date.
 */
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
    // The page shows, and the confirm records, the same name the texts carry.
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
  // The other half of the request trail (Privacy addendum P.4): who asked, from the signed link, now that the client has agreed. Ids only.
  console.log(
    JSON.stringify({ event: "sms_consent_request_confirmed", studioId: loaded.studioId, clientId: loaded.clientId, requesterId: loaded.requesterId, timestamp: now.toISOString() }),
  );
  return { ok: true };
}
