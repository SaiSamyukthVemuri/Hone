import type { SupabaseClient } from "@supabase/supabase-js";
import { readSmsPermissionFacts } from "./consent-ledger-store";
import { smsSendVerdict } from "./consent-ledger";
import { normalizePhoneForSms } from "./phone";
import { resolveStudioSmsSender } from "./studio-sender";

// HON-93: what the chart shows about a client's text consent when texts are PAUSED for want of a current agreement. Only two states are
// shown, both with "Request text consent": consent given under wording that is on the renewal list (needs_renewed_consent), and an old
// consent with no wording recorded (needs_fresh_consent). Anything else (sending, stopped, never agreed, no approved sender, a failed
// read) shows nothing here. Read-only.

export type ClientTextConsentState = "needs_renewed_consent" | "needs_fresh_consent" | null;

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

export async function readClientTextConsentState(
  admin: SupabaseClient,
  studioId: string,
  client: { phone: string | null; sms_opted_out_at?: string | null; sms_opt_out_source?: string | null },
  deps: Deps = { sender: resolveStudioSmsSender, facts: readSmsPermissionFacts },
): Promise<ClientTextConsentState> {
  const phone = normalizePhoneForSms(client.phone);
  if (!phone) return null;
  if (optOutConsentCannotUndo(client)) return null; // before any read: no renewal state can lift a practitioner's withdrawal
  try {
    const sender = await deps.sender(admin, studioId);
    if (!sender.ok) return null;
    const rowStopAt = client.sms_opt_out_source === "twilio_stop" ? (client.sms_opted_out_at ?? null) : null;
    const read = await deps.facts(admin, studioId, phone, rowStopAt);
    if (!read.ok) return null;
    const v = smsSendVerdict(read.facts, { purpose: "appointment_reminders", sender: sender.senderE164, rowStopAt });
    return !v.ok && (v.reason === "needs_renewed_consent" || v.reason === "needs_fresh_consent") ? v.reason : null;
  } catch {
    return null;
  }
}

/**
 * The chart's loader: 0426's facts reader is EXECUTE-granted to service_role alone, so the admin client is created here (allowlisted in
 * tests/security/service-role-allowlist.ts) and used only for that read, for the server-resolved studio and a client the member already read.
 */
export async function loadClientTextConsentState(
  studioId: string,
  client: { phone: string | null; sms_opted_out_at?: string | null; sms_opt_out_source?: string | null },
): Promise<ClientTextConsentState> {
  if (!normalizePhoneForSms(client.phone)) return null;
  const { createAdminClient } = await import("@/lib/supabase/admin-server");
  return readClientTextConsentState(createAdminClient(), studioId, client);
}
