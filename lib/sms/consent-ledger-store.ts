import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SmsType } from "@/lib/types/database";
import {
  currentSmsSender,
  parseSmsPermissionFacts,
  purposeForSmsType,
  smsSendVerdict,
  stopBlocks,
  type SmsConsentPurpose,
  type SmsPermissionFacts,
  type SmsVerdictReason,
} from "./consent-ledger";

// The database side of lib/sms/consent-ledger.ts: one reader and two writers, each a service_role-only definer (0409 / 0410). Never throws;
// a failed or malformed read is `{ ok: false }` and every caller fails CLOSED (no SMS; email is a separate channel and is unaffected).
// Nothing here logs a number.

export type FactsRead = { ok: true; facts: SmsPermissionFacts } | { ok: false };

export async function readSmsPermissionFacts(
  admin: SupabaseClient,
  studioId: string | null,
  phone: string,
): Promise<FactsRead> {
  try {
    const { data, error } = await admin.rpc("sms_send_permission_facts", { p_studio_id: studioId, p_phone: phone });
    if (error) return { ok: false };
    const facts = parseSmsPermissionFacts(data);
    return facts ? { ok: true, facts } : { ok: false };
  } catch {
    return { ok: false };
  }
}

export type AppointmentSmsPermission = { ok: true } | { ok: false; reason: SmsVerdictReason | "permission_read_failed" };

/** The send-time check for one appointment SMS: consent for its purpose at this studio and phone, and no standing STOP. */
export async function checkAppointmentSmsPermission(
  admin: SupabaseClient,
  input: {
    studioId: string;
    phone: string;
    smsType: SmsType;
    sender?: string | null;
    /** The client row's Twilio-STOP stamp (sms_opted_out_at when sms_opt_out_source is 'twilio_stop'); it stands until a later START. */
    rowStopAt?: string | null;
  },
): Promise<AppointmentSmsPermission> {
  const read = await readSmsPermissionFacts(admin, input.studioId, input.phone);
  if (!read.ok) return { ok: false, reason: "permission_read_failed" };
  return smsSendVerdict(read.facts, {
    purpose: purposeForSmsType(input.smsType),
    sender: input.sender === undefined ? currentSmsSender() : input.sender,
    rowStopAt: input.rowStopAt ?? null,
  });
}

/** Whether the keyword ledger holds a standing STOP for this phone against today's sender. `{ ok: false }` = unknown (fail closed). */
export async function ledgerStopStands(
  admin: SupabaseClient,
  phone: string,
): Promise<{ ok: true; stopped: boolean } | { ok: false }> {
  const read = await readSmsPermissionFacts(admin, null, phone);
  if (!read.ok) return { ok: false };
  if (!read.facts.phone) return { ok: true, stopped: false };
  return { ok: true, stopped: stopBlocks(read.facts.keywords, currentSmsSender()) };
}

/** What 0410 record_sms_keyword answered (see decideStop / decideStart), or "error" when it could not be reached. */
export type KeywordRecord = "recorded" | "restored" | "duplicate" | "nothing_to_stop" | "noop" | "error";
const KEYWORD_RECORDS: ReadonlySet<string> = new Set(["recorded", "restored", "duplicate", "nothing_to_stop", "noop"]);

export async function recordSmsKeyword(
  admin: SupabaseClient,
  input: { sender: string; phone: string; kind: "stop" | "start"; messageSid: string | null },
): Promise<KeywordRecord> {
  try {
    const { data, error } = await admin.rpc("record_sms_keyword", {
      p_sender: input.sender,
      p_phone: input.phone,
      p_kind: input.kind,
      p_message_sid: input.messageSid,
    });
    if (error) return "error";
    return typeof data === "string" && KEYWORD_RECORDS.has(data) ? (data as KeywordRecord) : "error";
  } catch {
    return "error";
  }
}

/** Records a booking's SMS consent, one ledger row per purpose, with the exact wording shown. */
export async function recordSmsConsent(
  admin: SupabaseClient,
  input: {
    studioId: string;
    clientId: string;
    purposes: ReadonlyArray<SmsConsentPurpose>;
    wordingText: string;
    wordingVersion: string;
  },
): Promise<{ ok: true; rows: number } | { ok: false; code: string | null }> {
  try {
    const { data, error } = await admin.rpc("record_sms_consent", {
      p_studio_id: input.studioId,
      p_client_id: input.clientId,
      p_purposes: [...input.purposes],
      p_wording_text: input.wordingText,
      p_wording_version: input.wordingVersion,
    });
    if (error) return { ok: false, code: error.code ?? null };
    return { ok: true, rows: typeof data === "number" ? data : 0 };
  } catch {
    return { ok: false, code: null };
  }
}

/** The STOP with this MessageSid: its ledger time and whether a later START on its sender lifted it (0410 sms_stop_event_state). */
export async function readStopEventState(
  admin: SupabaseClient,
  messageSid: string,
): Promise<{ ok: true; state: { occurredAt: string; lifted: boolean } | null } | { ok: false }> {
  try {
    const { data, error } = await admin.rpc("sms_stop_event_state", { p_message_sid: messageSid });
    if (error) return { ok: false };
    if (data === null || data === undefined) return { ok: true, state: null };
    const d = data as Record<string, unknown>;
    if (typeof d.occurred_at !== "string" || typeof d.lifted !== "boolean") return { ok: false };
    return { ok: true, state: { occurredAt: d.occurred_at, lifted: d.lifted } };
  } catch {
    return { ok: false };
  }
}

/** Twilio's "attempt to send to unsubscribed recipient": the carrier or Twilio already blocks this (sender, phone). */
export const PROVIDER_UNSUBSCRIBED_ERROR = 21610;

/**
 * Sam (4 Dec 2026): a 21610 refusal means Twilio blocks this (sender, phone) until the phone sends START to that sender, so Hone records it
 * as a STOP on that sender (0410 record_sms_provider_stop, idempotent: a retry while it stands writes nothing), even where Hone's own
 * consent would allow the text. The sender is the one this deployment sends from (null with a Messaging Service: an unknown-sender STOP).
 * Never throws; a failed write is retried by the next refusal.
 */
export async function noteProviderOptOut(
  admin: SupabaseClient,
  to: string,
  result: { ok: boolean; providerErrorCode?: number },
): Promise<void> {
  if (result.ok || result.providerErrorCode !== PROVIDER_UNSUBSCRIBED_ERROR) return;
  try {
    await admin.rpc("record_sms_provider_stop", { p_sender: currentSmsSender(), p_phone: to });
  } catch {
    // best effort: Twilio itself still blocks the pair
  }
}
