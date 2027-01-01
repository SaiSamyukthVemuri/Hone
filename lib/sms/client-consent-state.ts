import type { SupabaseClient } from "@supabase/supabase-js";
import { readSmsPermissionFacts } from "./consent-ledger-store";
import { rowStopStands, SMS_CONSENT_PURPOSES, smsSendVerdict, stopBlocks } from "./consent-ledger";
import type { ConsentGateInput } from "./consent-gate";
import { readPersonalRenewal } from "./personal-renewal";
import { readClientAvailability } from "./client-sms-availability";
import { isSmsDestinationInScope, normalizePhoneForSms } from "./phone";
import { resolveStudioSmsSender, smsDestinationScope } from "./studio-sender";

export type ClientTextConsentState = "needs_renewed_consent" | "needs_fresh_consent" | null;
export type ClientTextConsent = { state: ClientTextConsentState };

type ChartClient = {
  id?: string;
  email?: string | null;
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

export async function readClientRenewal(
  admin: SupabaseClient,
  studioId: string,
  client: ChartClient,
  deps: Deps = { sender: resolveStudioSmsSender, facts: readSmsPermissionFacts },
) {
  const phone = normalizePhoneForSms(client.phone);
  if (!client.id || !phone || !client.sms_consent_at || client.archived_at || optOutConsentCannotUndo(client)) return null;
  try {
    const sender = await deps.sender(admin, studioId);
    if (!sender.ok || !isSmsDestinationInScope(phone, smsDestinationScope(sender))) return null;
    const availability = await readClientAvailability(admin, studioId);
    if (availability === "closed" || (availability !== "ordinary" && sender.account.owner !== "hone")) return null;
    const rowStopAt = client.sms_opt_out_source === "twilio_stop" ? (client.sms_opted_out_at ?? null) : null;
    const read = await deps.facts(admin, studioId, phone, rowStopAt);
    if (!read.ok || read.facts.phone !== phone || read.facts.withdrawn || read.facts.keyringGap) return null;
    const { keywords, stampExplained } = read.facts;
    // Security: a renewal invitation must not cross a STOP on any number.
    if (stopBlocks(keywords, null) || rowStopStands(keywords, sender.senderE164, rowStopAt, stampExplained)) return null;
    const email = client.email?.trim() || null;
    const context = await readPersonalRenewal(admin, { studioId, clientId: client.id, phone, email });
    if (!context) return null;
    // Constraint: The client RPC decides eligibility. Phone-wide facts only explain it.
    const earlier = SMS_CONSENT_PURPOSES.some((purpose) => {
      const verdict = smsSendVerdict(read.facts, { purpose, sender: sender.senderE164, rowStopAt });
      return !verdict.ok && verdict.reason === "needs_renewed_consent";
    });
    const state: NonNullable<ClientTextConsentState> = earlier ? "needs_renewed_consent" : "needs_fresh_consent";
    return { state, revision: context.revision, phone, email, sender, availability };
  } catch {
    return null;
  }
}

export async function readClientTextConsent(
  admin: SupabaseClient,
  studio: ConsentGateInput["studio"],
  client: ChartClient,
  deps?: Deps,
): Promise<ClientTextConsent> {
  return { state: await readClientTextConsentState(admin, studio.id, client, deps) };
}

export async function readClientTextConsentState(
  admin: SupabaseClient,
  studioId: string,
  client: ChartClient,
  deps?: Deps,
): Promise<ClientTextConsentState> {
  return (await readClientRenewal(admin, studioId, client, deps))?.state ?? null;
}

export async function loadClientTextConsentState(studio: ConsentGateInput["studio"], client: ChartClient): Promise<ClientTextConsent> {
  if (!normalizePhoneForSms(client.phone)) return { state: null };
  const { createAdminClient } = await import("@/lib/supabase/admin-server");
  return readClientTextConsent(createAdminClient(), studio, client);
}
