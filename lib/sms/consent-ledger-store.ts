import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SmsType } from "@/lib/types/database";
import { normalizePhoneForSms } from "./phone";
import { ledgerPhoneArgs } from "./phone-hash";
import { resolveStudioSmsSender } from "./studio-sender";
import { smsStackObjectAbsent } from "./stack-objects";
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


export type FactsRead = { ok: true; facts: SmsPermissionFacts } | { ok: false; notApplied?: true };

export async function readSmsPermissionFacts(
  admin: SupabaseClient,
  studioId: string | null,
  phone: string,
  rowStopAt: string | null = null,
): Promise<FactsRead> {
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
    if (error) return smsStackObjectAbsent(error, "sms_send_permission_facts") ? { ok: false, notApplied: true } : { ok: false };
    const facts = parseSmsPermissionFacts(data);
    if (!facts || facts.keyringGap === true) return { ok: false };
    return { ok: true, facts };
  } catch {
    return { ok: false };
  }
}

export type AppointmentSmsPermission = { ok: true; notApplied?: true } | { ok: false; reason: SmsVerdictReason | "permission_read_failed" };

export function appointmentSendVerdict(
  facts: SmsPermissionFacts,
  input: {
    studioId: string;
    purpose: SmsConsentPurpose;
    sender: string | null;
    rowStopAt: string | null;
  },
) {
  return smsSendVerdict(facts, {
    purpose: input.purpose,
    sender: input.sender,
    rowStopAt: input.rowStopAt,
  });
}

export async function checkAppointmentSmsPermission(
  admin: SupabaseClient,
  input: {
    studioId: string;
    phone: string;
    smsType: SmsType;
    sender?: string | null;
    rowStopAt?: string | null;
    rowConsentAt: string | null;
    appointmentId?: string | null;
  },
): Promise<AppointmentSmsPermission> {
  const purpose = purposeForSmsType(input.smsType);
  const read = await readSmsPermissionFacts(admin, input.studioId, input.phone, input.rowStopAt ?? null);
  // Constraint: before 0410 is applied, production's rule; a row STOP stamp still refuses.
  const verdict: AppointmentSmsPermission = !read.ok
    ? read.notApplied
      ? input.rowStopAt
        ? { ok: false, reason: "stopped" }
        : { ok: true, notApplied: true }
      : { ok: false, reason: "permission_read_failed" }
    : appointmentSendVerdict(read.facts, {
        studioId: input.studioId,
        purpose,
        sender: input.sender === undefined ? null : input.sender,
        rowStopAt: input.rowStopAt ?? null,
      });
  const line = { studioId: input.studioId, appointmentId: input.appointmentId ?? null, smsType: input.smsType, purpose, timestamp: new Date().toISOString() };
  if (verdict.ok && verdict.notApplied) console.log(JSON.stringify({ event: "sms_stack_not_applied_send", ...line }));
  if (!verdict.ok) console.log(JSON.stringify({ event: "sms_send_permission_skip", reason: verdict.reason, ...line }));
  return verdict;
}

export async function ledgerAnyStopExists(
  admin: SupabaseClient,
  phone: string,
): Promise<{ ok: true; stopped: boolean } | { ok: false }> {
  const read = await readSmsPermissionFacts(admin, null, phone);
  if (!read.ok) return read.notApplied ? { ok: true, stopped: false } : { ok: false };
  if (!read.facts.phone) return { ok: true, stopped: false };
  return { ok: true, stopped: read.facts.keywords.some((k) => k.lastStopAt !== null) };
}

export type KeywordRecord = "recorded" | "restored" | "duplicate" | "nothing_to_stop" | "noop" | "not_applied" | "error";
const KEYWORD_RECORDS: ReadonlySet<string> = new Set(["recorded", "restored", "duplicate", "nothing_to_stop", "noop"]);

export async function recordSmsKeyword(
  admin: SupabaseClient,
  input: { sender: string; phone: string; kind: "stop" | "start"; messageSid: string | null },
): Promise<KeywordRecord> {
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
    if (error) return smsStackObjectAbsent(error, "record_sms_keyword") ? "not_applied" : "error";
    return typeof data === "string" && KEYWORD_RECORDS.has(data) ? (data as KeywordRecord) : "error";
  } catch {
    return "error";
  }
}

export async function recordSmsConsent(
  admin: SupabaseClient,
  input: {
    studioId: string;
    clientId: string;
    agreedPhone: string;
    purposes: ReadonlyArray<SmsConsentPurpose>;
    wordingText: string;
    wordingVersion: string;
    source: "public_booking" | "practitioner_requested";
  },
): Promise<{ ok: true; rows: number } | { ok: false; code: string | null; notApplied?: true }> {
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
    if (error) {
      return smsStackObjectAbsent(error, "record_sms_consent") ? { ok: false, code: error.code ?? null, notApplied: true } : { ok: false, code: error.code ?? null };
    }
    return { ok: true, rows: typeof data === "number" ? data : 0 };
  } catch {
    return { ok: false, code: null };
  }
}

export async function readStopEventState(
  admin: SupabaseClient,
  messageSid: string,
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

export const PROVIDER_UNSUBSCRIBED_ERROR = 21610;

export async function noteProviderOptOut(
  admin: SupabaseClient,
  to: string,
  result: { ok: boolean; providerErrorCode?: number },
  sender: string | null,
): Promise<void> {
  if (result.ok || result.providerErrorCode !== PROVIDER_UNSUBSCRIBED_ERROR) return;
  const hashes = ledgerPhoneArgs(to);
  if (!hashes.ok) return;
  try {
    await admin.rpc("record_sms_provider_stop", { p_sender: sender, p_phone: to, ...hashes.args });
  } catch {
  }
}

export async function readTextingResumes(
  admin: SupabaseClient,
  phone: string,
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
    const sendsFromThisNumber = new Map<string, boolean>();
    for (const row of rows) {
      if (row.archived_at || !row.sms_consent_at) continue;
      if (row.sms_opted_out_at && row.sms_opt_out_source !== "twilio_stop") continue;
      const rowStopAt = row.sms_opt_out_source === "twilio_stop" ? row.sms_opted_out_at : null;
      const facts = await readSmsPermissionFacts(admin, row.studio_id, e164, rowStopAt);
      if (!facts.ok) return { ok: false };
      if (rowStopStands(facts.facts.keywords, sender, rowStopAt, facts.facts.stampExplained === true)) rowStampStands = true;
      if (!sender) continue;
      if (!sendsFromThisNumber.has(row.studio_id)) {
        const resolved = await resolveStudioSmsSender(admin, row.studio_id);
        if (!resolved.ok && resolved.reason !== "no_active_sender") return { ok: false };
        sendsFromThisNumber.set(row.studio_id, resolved.ok && resolved.senderE164 === sender);
      }
      if (!sendsFromThisNumber.get(row.studio_id)) continue;
      for (const purpose of SMS_CONSENT_PURPOSES) {
        if (appointmentSendVerdict(facts.facts, { studioId: row.studio_id, purpose, sender, rowStopAt }).ok) {
          resumes = true;
        }
      }
    }
    return { ok: true, resumes, stillBlocked: unknownSenderStopStands(base.facts.keywords) || rowStampStands };
  } catch {
    return { ok: false };
  }
}
