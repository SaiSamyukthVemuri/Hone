import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SmsType } from "@/lib/types/database";
import { normalizePhoneForSms } from "./phone";
import { legacyConsentGrace } from "./legacy-consent-grace";
import {
  SMS_CONSENT_PURPOSES,
  rowStopStands,
  unknownSenderStopStands,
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
  /** The client row's Twilio-STOP stamp, when there is one: SQL compares it to STARTs and consents at microsecond precision. */
  rowStopAt: string | null = null,
): Promise<FactsRead> {
  try {
    const { data, error } = await admin.rpc("sms_send_permission_facts", {
      p_studio_id: studioId,
      p_phone: phone,
      ...(rowStopAt ? { p_row_stop_at: rowStopAt } : {}),
    });
    if (error) return { ok: false };
    const facts = parseSmsPermissionFacts(data);
    return facts ? { ok: true, facts } : { ok: false };
  } catch {
    return { ok: false };
  }
}

export type AppointmentSmsPermission = { ok: true; grace?: true } | { ok: false; reason: SmsVerdictReason | "permission_read_failed" };

/**
 * THE appointment-text verdict for one studio, purpose and sender, with that studio's legacy-consent grace decided here and only here.
 * The send check and the START read-back both call it, so the reply to START can never disagree with what the send path will do
 * (Codex P2 4818636602 on #1941: the read-back once omitted the grace).
 */
export function appointmentSendVerdict(
  facts: SmsPermissionFacts,
  input: {
    studioId: string;
    purpose: SmsConsentPurpose;
    sender: string | null;
    rowStopAt: string | null;
    /** The client row's sms_consent_at: the grace covers only a consent recorded before the grace started. */
    rowConsentAt: string | null;
    now?: Date;
  },
) {
  return smsSendVerdict(facts, {
    purpose: input.purpose,
    sender: input.sender,
    rowStopAt: input.rowStopAt,
    legacyGrace: legacyConsentGrace(process.env, input.studioId, input.now ?? new Date(), input.rowConsentAt),
  });
}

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
    /** The client row's sms_consent_at. Required: a legacy-consent grace is decided from it (only a consent before the grace start). */
    rowConsentAt: string | null;
    /** For the log lines only. */
    appointmentId?: string | null;
  },
): Promise<AppointmentSmsPermission> {
  const purpose = purposeForSmsType(input.smsType);
  const read = await readSmsPermissionFacts(admin, input.studioId, input.phone, input.rowStopAt ?? null);
  const verdict: AppointmentSmsPermission = !read.ok
    ? { ok: false, reason: "permission_read_failed" }
    : appointmentSendVerdict(read.facts, {
        studioId: input.studioId,
        purpose,
        sender: input.sender === undefined ? currentSmsSender() : input.sender,
        rowStopAt: input.rowStopAt ?? null,
        rowConsentAt: input.rowConsentAt,
      });
  // Never silent, never a phone: a grace send is counted (one line per send), and every refusal says why.
  const line = { studioId: input.studioId, appointmentId: input.appointmentId ?? null, smsType: input.smsType, purpose, timestamp: new Date().toISOString() };
  if (verdict.ok && verdict.grace) console.log(JSON.stringify({ event: "sms_legacy_consent_grace_send", ...line }));
  if (!verdict.ok) console.log(JSON.stringify({ event: "sms_send_permission_skip", reason: verdict.reason, ...line }));
  return verdict;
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
    /** The phone the client agreed WITH (the submitted number). 0409 records nothing when it is no longer the client's stored number. */
    agreedPhone: string;
    purposes: ReadonlyArray<SmsConsentPurpose>;
    wordingText: string;
    wordingVersion: string;
  },
): Promise<{ ok: true; rows: number } | { ok: false; code: string | null }> {
  try {
    const { data, error } = await admin.rpc("record_sms_consent", {
      p_studio_id: input.studioId,
      p_client_id: input.clientId,
      p_agreed_phone: input.agreedPhone,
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

/**
 * The read-back behind Hone's START reply. For this phone and the number the START was sent to: does at least one previously agreed purpose, at
 * any studio holding the number, now pass the full send verdict (`resumes`)? And does a block still stand (`stillBlocked`: an
 * unknown-sender STOP, or a Twilio-STOP row stamp the ledger has not lifted)? `{ ok: false }` when anything could not be read: the caller
 * then says nothing rather than guess.
 */
export async function readTextingResumes(
  admin: SupabaseClient,
  phone: string,
  startedNumber: string,
): Promise<{ ok: true; resumes: boolean; stillBlocked: boolean } | { ok: false }> {
  const e164 = normalizePhoneForSms(phone);
  if (!e164) return { ok: true, resumes: false, stillBlocked: false };
  // START restores only the number that received it (Sam, 7 Dec 2026), so "back on" is judged for texts FROM that number.
  const sender = normalizePhoneForSms(startedNumber);
  try {
    const base = await readSmsPermissionFacts(admin, null, e164);
    if (!base.ok) return { ok: false };
    const { data, error } = await admin
      .from("clients")
      .select("studio_id, sms_consent_at, sms_opted_out_at, sms_opt_out_source, archived_at")
      .eq("sms_phone", e164)
      .limit(200);
    if (error || !Array.isArray(data)) return { ok: false };
    const rows = data as Array<{
      studio_id: string;
      sms_consent_at: string | null;
      sms_opted_out_at: string | null;
      sms_opt_out_source: string | null;
      archived_at: string | null;
    }>;
    let resumes = false;
    let rowStampStands = false;
    for (const row of rows) {
      if (row.archived_at || !row.sms_consent_at) continue;
      if (row.sms_opted_out_at && row.sms_opt_out_source !== "twilio_stop") continue; // a practitioner's withdrawal
      const rowStopAt = row.sms_opt_out_source === "twilio_stop" ? row.sms_opted_out_at : null;
      const facts = await readSmsPermissionFacts(admin, row.studio_id, e164, rowStopAt);
      if (!facts.ok) return { ok: false };
      if (rowStopStands(facts.facts.keywords, sender, rowStopAt)) rowStampStands = true;
      for (const purpose of SMS_CONSENT_PURPOSES) {
        // The send path's own verdict, grace included, for this row's studio.
        if (appointmentSendVerdict(facts.facts, { studioId: row.studio_id, purpose, sender, rowStopAt, rowConsentAt: row.sms_consent_at }).ok) {
          resumes = true;
        }
      }
    }
    return { ok: true, resumes, stillBlocked: unknownSenderStopStands(base.facts.keywords) || rowStampStands };
  } catch {
    return { ok: false };
  }
}
