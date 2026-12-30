import type { SupabaseClient } from "@supabase/supabase-js";
import { checkCurrentConsent } from "./current-consent";
import { readSmsPermissionFacts } from "./consent-ledger-store";
import { smsSendVerdict } from "./consent-ledger";
import type { ConsentGateInput } from "./consent-gate";
import { normalizePhoneForSms } from "./phone";
import { resolveStudioSmsSender } from "./studio-sender";


export type ClientTextConsentState = "needs_renewed_consent" | "needs_fresh_consent" | null;

export type ClientTextConsent = { state: ClientTextConsentState };

type ChartClient = {
  id?: string;
  phone: string | null;
  sms_consent_at?: string | null;
  sms_opted_out_at?: string | null;
  sms_opt_out_source?: string | null;
  archived_at?: string | null;
};

type Deps = {
  sender: typeof resolveStudioSmsSender;
  facts: typeof readSmsPermissionFacts;
};

export function optOutConsentCannotUndo(client: { sms_opted_out_at?: string | null; sms_opt_out_source?: string | null }): boolean {
  return Boolean(client.sms_opted_out_at) && client.sms_opt_out_source !== "twilio_stop";
}

export async function readClientTextConsent(
  admin: SupabaseClient,
  studio: ConsentGateInput["studio"],
  client: ChartClient,
  deps: Deps = { sender: resolveStudioSmsSender, facts: readSmsPermissionFacts },
): Promise<ClientTextConsent> {
  const none: ClientTextConsent = { state: null };
  const studioId = studio.id;
  const phone = normalizePhoneForSms(client.phone);
  if (!phone || !client.sms_consent_at || client.archived_at) return none;
  if (optOutConsentCannotUndo(client)) return none;
  try {
    const sender = await deps.sender(admin, studioId);
    if (!sender.ok) return none;
    const rowStopAt = client.sms_opt_out_source === "twilio_stop" ? (client.sms_opted_out_at ?? null) : null;
    const read = await deps.facts(admin, studioId, phone, rowStopAt);
    if (!read.ok) return none;
    const v = smsSendVerdict(read.facts, { purpose: "appointment_reminders", sender: sender.senderE164, rowStopAt });
    if (v.ok && client.id) {
      const bound = await checkCurrentConsent(admin, { studioId, clientId: client.id, phone }, "appointment_reminders");
      return !bound.ok && bound.reason !== "permission_read_failed" ? { state: bound.reason } : none;
    }
    const state = !v.ok && (v.reason === "needs_renewed_consent" || v.reason === "needs_fresh_consent") ? v.reason : null;
    return { state };
  } catch {
    return none;
  }
}

export async function readClientTextConsentState(
  admin: SupabaseClient,
  studioId: string,
  client: ChartClient,
  deps: Deps = { sender: resolveStudioSmsSender, facts: readSmsPermissionFacts },
): Promise<ClientTextConsentState> {
  const noSwitches = { id: studioId, send_confirmation_sms: false, send_24h_sms_reminders: false, send_2h_sms_reminders: false };
  return (await readClientTextConsent(admin, noSwitches, client, deps)).state;
}

export async function loadClientTextConsentState(studio: ConsentGateInput["studio"], client: ChartClient): Promise<ClientTextConsent> {
  if (!normalizePhoneForSms(client.phone)) return { state: null };
  const { createAdminClient } = await import("@/lib/supabase/admin-server");
  return readClientTextConsent(createAdminClient(), studio, client);
}
