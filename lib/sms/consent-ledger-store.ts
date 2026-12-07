import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SmsType } from "@/lib/types/database";
import { normalizePhoneForSms } from "./phone";
import { ledgerPhoneArgs } from "./phone-hash";
import { resolveStudioSmsSender } from "./studio-sender";
import { legacyConsentGrace } from "./legacy-consent-grace";
import {
  SMS_CONSENT_PURPOSES,
  rowStopStands,
  unknownSenderStopStands,
  parseSmsPermissionFacts,
  purposeForSmsType,
  smsSendVerdict,
  type SmsConsentPurpose,
  type SmsPermissionFacts,
  type SmsVerdictReason,
} from "./consent-ledger";
import { studioMaySendSms } from "./studio-allowlist";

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
  // HON-93: the keyword ledger holds the number as a keyed hash. No usable key means no read at all: the caller does not send.
  const hashes = ledgerPhoneArgs(phone);
  if (!hashes.ok) return { ok: false };
  try {
    const { data, error } = await admin.rpc("sms_send_permission_facts", {
      p_studio_id: studioId,
      p_phone: phone,
      ...(rowStopAt ? { p_row_stop_at: rowStopAt } : {}),
      p_phone_hashes: hashes.args.p_phone_hashes,
      p_key_ids: hashes.args.p_key_ids,
    });
    if (error) return { ok: false };
    const facts = parseSmsPermissionFacts(data);
    // The ledger holds a hash under a key this process does not have: opt-outs hashed under it cannot be matched, so nothing may be sent.
    if (!facts || facts.keyringGap === true) return { ok: false };
    return { ok: true, facts };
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
        sender: input.sender === undefined ? null : input.sender,
        rowStopAt: input.rowStopAt ?? null,
        rowConsentAt: input.rowConsentAt,
      });
  // Never silent, never a phone: a grace send is counted (one line per send), and every refusal says why.
  const line = { studioId: input.studioId, appointmentId: input.appointmentId ?? null, smsType: input.smsType, purpose, timestamp: new Date().toISOString() };
  if (verdict.ok && verdict.grace) console.log(JSON.stringify({ event: "sms_legacy_consent_grace_send", ...line }));
  if (!verdict.ok) console.log(JSON.stringify({ event: "sms_send_permission_skip", reason: verdict.reason, ...line }));
  return verdict;
}

/**
 * Whether the keyword ledger holds ANY STOP for this phone: any sender, whether or not a START later lifted it (Sam, 5 Dec 2026). Waitlist
 * texts are suppressed by a STOP at any number, and START never restores them, which is how the terminal row stamps already behave; a
 * STOP that reached only the ledger (a phone no row carried yet) must not be weaker. `{ ok: false }` = unknown (fail closed).
 */
export async function ledgerAnyStopExists(
  admin: SupabaseClient,
  phone: string,
): Promise<{ ok: true; stopped: boolean } | { ok: false }> {
  const read = await readSmsPermissionFacts(admin, null, phone);
  if (!read.ok) return { ok: false };
  if (!read.facts.phone) return { ok: true, stopped: false };
  return { ok: true, stopped: read.facts.keywords.some((k) => k.lastStopAt !== null) };
}

/** What 0410 record_sms_keyword answered (see decideStop / decideStart), or "error" when it could not be reached. */
export type KeywordRecord = "recorded" | "restored" | "duplicate" | "nothing_to_stop" | "noop" | "error";
const KEYWORD_RECORDS: ReadonlySet<string> = new Set(["recorded", "restored", "duplicate", "nothing_to_stop", "noop"]);

export async function recordSmsKeyword(
  admin: SupabaseClient,
  input: { sender: string; phone: string; kind: "stop" | "start"; messageSid: string | null },
): Promise<KeywordRecord> {
  // No usable key: record nothing (never a plaintext row). "error" makes the inbound route answer 500, so the provider retries the keyword.
  const hashes = ledgerPhoneArgs(input.phone);
  if (!hashes.ok) return "error";
  try {
    const { data, error } = await admin.rpc("record_sms_keyword", {
      p_sender: input.sender,
      p_phone: input.phone,
      p_kind: input.kind,
      p_message_sid: input.messageSid,
      ...hashes.args,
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
    /** 0426: where the agreement was given. practitioner_requested = the client's own submit on a link their practitioner sent. */
    source: "public_booking" | "practitioner_requested";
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
      p_source: input.source,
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
  /** The phone the STOP came from: its hashes let SQL see a START written under another key. */
  phone: string,
): Promise<{ ok: true; state: { occurredAt: string; lifted: boolean } | null } | { ok: false }> {
  const hashes = ledgerPhoneArgs(phone);
  if (!hashes.ok) return { ok: false };
  try {
    const { data, error } = await admin.rpc("sms_stop_event_state", { p_message_sid: messageSid, p_phone_hashes: hashes.args.p_phone_hashes, p_phone: phone });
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
 * consent would allow the text. The sender is the studio number the text left from (HON-93; null only when it is not known: an unknown-sender STOP).
 * Never throws; a failed write is retried by the next refusal.
 */
export async function noteProviderOptOut(
  admin: SupabaseClient,
  to: string,
  result: { ok: boolean; providerErrorCode?: number },
  sender: string | null,
): Promise<void> {
  if (result.ok || result.providerErrorCode !== PROVIDER_UNSUBSCRIBED_ERROR) return;
  // No usable key: record nothing rather than a plaintext row (Twilio itself still blocks the pair, and the next refusal tries again).
  const hashes = ledgerPhoneArgs(to);
  if (!hashes.ok) return;
  try {
    await admin.rpc("record_sms_provider_stop", { p_sender: sender, p_phone: to, ...hashes.args });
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
  /** The number the START was sent to (the inbound `To`), E.164; null when unknown (fails closed). */
  sender: string | null,
): Promise<{ ok: true; resumes: boolean; stillBlocked: boolean } | { ok: false }> {
  const e164 = normalizePhoneForSms(phone);
  if (!e164) return { ok: true, resumes: false, stillBlocked: false };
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
    // Codex 4817536064 (HON-93): only a studio whose APPROVED sender is the number texted can be "back on" from this START. Another
    // studio's consent read against this number would pass while that studio is still stopped on its own number. A sender that cannot be
    // read fails the whole read-back closed (the caller then says nothing).
    const sendsFromThisNumber = new Map<string, boolean>();
    for (const row of rows) {
      if (row.archived_at || !row.sms_consent_at) continue;
      if (row.sms_opted_out_at && row.sms_opt_out_source !== "twilio_stop") continue; // a practitioner's withdrawal
      const rowStopAt = row.sms_opt_out_source === "twilio_stop" ? row.sms_opted_out_at : null;
      const facts = await readSmsPermissionFacts(admin, row.studio_id, e164, rowStopAt);
      if (!facts.ok) return { ok: false };
      if (rowStopStands(facts.facts.keywords, sender, rowStopAt, facts.facts.stampExplained === true)) rowStampStands = true;
      if (!sender) continue;
      // The pilot allowlist, the same gate passesConsentGate applies to every appointment send: a studio off it sends nothing, so its
      // consent never reads as resumed (Codex P2 4818895769).
      if (!studioMaySendSms(row.studio_id)) continue;
      if (!sendsFromThisNumber.has(row.studio_id)) {
        const resolved = await resolveStudioSmsSender(admin, row.studio_id);
        if (!resolved.ok && resolved.reason !== "no_active_sender") return { ok: false };
        sendsFromThisNumber.set(row.studio_id, resolved.ok && resolved.senderE164 === sender);
      }
      if (!sendsFromThisNumber.get(row.studio_id)) continue;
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
