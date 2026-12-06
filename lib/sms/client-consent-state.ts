import type { SupabaseClient } from "@supabase/supabase-js";
import { appointmentSendVerdict, readSmsPermissionFacts } from "./consent-ledger-store";
import { smsSendVerdict } from "./consent-ledger";
import { legacyConsentGraceWindow } from "./legacy-consent-grace";
import { normalizePhoneForSms } from "./phone";
import { studioMaySendSms } from "./studio-allowlist";
import { resolveStudioSmsSender } from "./studio-sender";

// HON-93: what the chart shows about a client's text consent when texts are PAUSED for want of a current agreement. Only two states are
// shown, both with "Request text consent": consent given under wording that is on the renewal list (needs_renewed_consent), and an old
// consent with no wording recorded (needs_fresh_consent). Anything else (sending, stopped, never agreed, no approved sender, a failed
// read) shows nothing here. Read-only.

export type ClientTextConsentState = "needs_renewed_consent" | "needs_fresh_consent" | null;

/**
 * The state above plus, while the studio's legacy-consent grace keeps this client's reminders going, the grace end. The grace is decided
 * by appointmentSendVerdict, the send path's own verdict, behind the pilot allowlist that passesConsentGate checks first, so the chart says
 * texts continue exactly when a reminder would be sent (release pack §1e problem 1). The state is unchanged by the grace: the grace is
 * not consent, so the request stays available.
 */
export type ClientTextConsent = { state: ClientTextConsentState; graceUntil: Date | null };

type Deps = {
  sender: typeof resolveStudioSmsSender;
  facts: typeof readSmsPermissionFacts;
};

/**
 * An opt-out a client's agreement can never undo: any sms_opted_out_at that is not a Twilio STOP stamp (a practitioner's withdrawal, or a
 * stamp of unknown source). passesConsentGate treats it as terminal and confirmSmsConsentRequest does not clear it, so the chart must not
 * offer "agree again" for it and the server must not send one (Codex P2 4818625810 on #1997).
 */
export function optOutConsentCannotUndo(client: { sms_opted_out_at?: string | null; sms_opt_out_source?: string | null }): boolean {
  return Boolean(client.sms_opted_out_at) && client.sms_opt_out_source !== "twilio_stop";
}

export async function readClientTextConsent(
  admin: SupabaseClient,
  studioId: string,
  client: { phone: string | null; sms_opted_out_at?: string | null; sms_opt_out_source?: string | null },
  deps: Deps = { sender: resolveStudioSmsSender, facts: readSmsPermissionFacts },
  now: Date = new Date(),
): Promise<ClientTextConsent> {
  const none: ClientTextConsent = { state: null, graceUntil: null };
  const phone = normalizePhoneForSms(client.phone);
  if (!phone) return none;
  if (optOutConsentCannotUndo(client)) return none; // before any read: no renewal state can lift a practitioner's withdrawal
  try {
    const sender = await deps.sender(admin, studioId);
    if (!sender.ok) return none;
    const rowStopAt = client.sms_opt_out_source === "twilio_stop" ? (client.sms_opted_out_at ?? null) : null;
    const read = await deps.facts(admin, studioId, phone, rowStopAt);
    if (!read.ok) return none;
    const v = smsSendVerdict(read.facts, { purpose: "appointment_reminders", sender: sender.senderE164, rowStopAt });
    const state = !v.ok && (v.reason === "needs_renewed_consent" || v.reason === "needs_fresh_consent") ? v.reason : null;
    const send = appointmentSendVerdict(read.facts, { studioId, purpose: "appointment_reminders", sender: sender.senderE164, rowStopAt, now });
    const onGrace = send.ok && send.grace === true && studioMaySendSms(studioId);
    return { state, graceUntil: onGrace ? (legacyConsentGraceWindow(process.env, now)?.until ?? null) : null };
  } catch {
    return none;
  }
}

/** The paused state alone: what the server checks before it sends a consent request. */
export async function readClientTextConsentState(
  admin: SupabaseClient,
  studioId: string,
  client: { phone: string | null; sms_opted_out_at?: string | null; sms_opt_out_source?: string | null },
  deps: Deps = { sender: resolveStudioSmsSender, facts: readSmsPermissionFacts },
): Promise<ClientTextConsentState> {
  return (await readClientTextConsent(admin, studioId, client, deps)).state;
}

/**
 * The chart's loader: 0426's facts reader is EXECUTE-granted to service_role alone, so the admin client is created here (allowlisted in
 * tests/security/service-role-allowlist.ts) and used only for that read, for the server-resolved studio and a client the member already read.
 */
export async function loadClientTextConsentState(
  studioId: string,
  client: { phone: string | null; sms_opted_out_at?: string | null; sms_opt_out_source?: string | null },
): Promise<ClientTextConsent> {
  if (!normalizePhoneForSms(client.phone)) return { state: null, graceUntil: null };
  const { createAdminClient } = await import("@/lib/supabase/admin-server");
  return readClientTextConsent(createAdminClient(), studioId, client);
}
