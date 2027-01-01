import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SmsType } from "@/lib/types/database";
import { isSmsDestinationInScope, normalizePhoneForSms } from "./phone";
import { ACCOUNT_SID } from "./provider/types";
import { isSharedNumber, type TwilioAccount } from "./twilio-account";
import { pilotConsentMask } from "./appointment-sms-copy";
import { checkCurrentConsent } from "./current-consent";
import { ledgerPhoneMode } from "./phone-hash";
import { passesConsentGate, type ConsentGateInput } from "./consent-gate";
import { sharedNumberStaysSilent, stopSender } from "./shared-number-hold";
import { resolveStudioSmsSender, smsDestinationScope } from "./studio-sender";
import { rpcAcrossStackSignatures, smsStackObjectAbsent } from "./stack-objects";
import {
  rowStopStands,
  stopBlocks,
  unknownSenderStopStands,
  parseSmsPermissionFacts,
  purposeForSmsType,
  smsSendVerdict,
  type SmsConsentPurpose,
  type SmsPermissionFacts,
  type SmsVerdictReason,
} from "./consent-ledger";


type RelatedAccounts = { sharedStopAccounts?: readonly string[] };
export type FactsRead = ({ ok: true; facts: SmsPermissionFacts } & RelatedAccounts) | { ok: false; notApplied?: true };

// Security: an absent, malformed or oversized history must not be mistaken for an empty one.
function relatedAccounts(input: unknown): RelatedAccounts {
  if (!input || typeof input !== "object" || !("shared_stop_accounts" in input)) return {};
  const ids = input.shared_stop_accounts;
  if (!Array.isArray(ids) || ids.length > 8 || ids.some((id) => typeof id !== "string" || !ACCOUNT_SID.test(id))) return {};
  return { sharedStopAccounts: [...new Set<string>(ids)] };
}

export async function readSmsPermissionFacts(
  admin: SupabaseClient,
  studioId: string | null,
  phone: string,
  rowStopAt: string | null = null,
): Promise<FactsRead> {
  const mode = ledgerPhoneMode(phone);
  if (!mode.ok) return { ok: false };
  const base = { p_studio_id: studioId, p_phone: phone, ...(rowStopAt ? { p_row_stop_at: rowStopAt } : {}) };
  const signatures = mode.hashed ? [{ ...base, p_phone_hashes: mode.hashed.p_phone_hashes, p_key_ids: mode.hashed.p_key_ids }, base] : [base];
  const r = await rpcAcrossStackSignatures(admin, "sms_send_permission_facts", signatures);
  if (!r.ok) return r.notApplied ? { ok: false, notApplied: true } : { ok: false };
  const facts = parseSmsPermissionFacts(r.data);
  if (!facts || facts.keyringGap === true) return { ok: false };
  if (studioId !== null || rowStopAt !== null || !facts.phone || facts.phone !== normalizePhoneForSms(phone)) return { ok: true, facts };
  return { ok: true, facts, ...relatedAccounts(r.data) };
}

export type AppointmentSmsPermission = { ok: true } | { ok: false; reason: SmsVerdictReason | "permission_read_failed" };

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
    clientId?: string | null;
    appointmentId?: string | null;
  },
): Promise<AppointmentSmsPermission> {
  const purpose = purposeForSmsType(input.smsType);
  const read = await readSmsPermissionFacts(admin, input.studioId, input.phone, input.rowStopAt ?? null);
  // Security: a client stamp is never enough, including during initial rollout or rollback.
  const aggregate: AppointmentSmsPermission = !read.ok
    ? read.notApplied && input.rowStopAt
      ? { ok: false, reason: "stopped" }
      : { ok: false, reason: "permission_read_failed" }
    : appointmentSendVerdict(read.facts, {
        studioId: input.studioId,
        purpose,
        sender: input.sender === undefined ? null : input.sender,
        rowStopAt: input.rowStopAt ?? null,
      });
  const verdict = aggregate.ok ? await checkCurrentConsent(admin, input, purpose, input.smsType) : aggregate;
  const line = { studioId: input.studioId, appointmentId: input.appointmentId ?? null, smsType: input.smsType, purpose, timestamp: new Date().toISOString() };
  if (!verdict.ok) console.log(JSON.stringify({ event: "sms_send_permission_skip", reason: verdict.reason, ...line }));
  return verdict;
}

export async function ledgerAnyStopExists(
  admin: SupabaseClient,
  phone: string,
): Promise<({ ok: true; stopped: boolean } & RelatedAccounts) | { ok: false }> {
  const read = await readSmsPermissionFacts(admin, null, phone);
  if (!read.ok) return read.notApplied ? { ok: true, stopped: false, sharedStopAccounts: [] } : { ok: false };
  if (!read.facts.phone) return { ok: true, stopped: false };
  return { ok: true, stopped: read.facts.keywords.some((k) => k.lastStopAt !== null), sharedStopAccounts: read.sharedStopAccounts };
}

export type KeywordRecord = "recorded" | "restored" | "duplicate" | "nothing_to_stop" | "noop" | "not_applied" | "error";
const KEYWORD_RECORDS: ReadonlySet<string> = new Set(["recorded", "restored", "duplicate", "nothing_to_stop", "noop"]);

export async function recordSmsKeyword(
  admin: SupabaseClient,
  // Security: 0410 and 0423 record the receipt but cannot restore any permission for a START without a sender.
  input: { phone: string; messageSid: string | null } & ({ sender: string; kind: "stop" | "start" } | { sender: null; kind: "start" }),
): Promise<KeywordRecord> {
  const mode = ledgerPhoneMode(input.phone);
  if (!mode.ok) return "error";
  const sender = input.kind === "stop" ? stopSender(input.sender) : input.sender;
  const base = { p_sender: sender, p_phone: input.phone, p_kind: input.kind, p_message_sid: input.messageSid };
  const r = await rpcAcrossStackSignatures(admin, "record_sms_keyword", mode.hashed ? [{ ...base, ...mode.hashed }, base] : [base]);
  if (!r.ok) return r.notApplied ? "not_applied" : "error";
  return typeof r.data === "string" && KEYWORD_RECORDS.has(r.data) ? (r.data as KeywordRecord) : "error";
}

type SignedInput = { phone: string; messageSid: string | null; account: TwilioAccount } & (
  | { kind: "stop"; sender: string }
  | { kind: "start"; sender: string | null }
);
type SignedOutcome =
  | { result: "legacy" | "duplicate" | "ignored" | "restored" | "noop" }
  | { result: "error"; held: number | null; phoneHeld: boolean }
  | { result: "recorded"; assigned: boolean; clients: number; prospects: number; auditFailed: boolean };

const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function signedOutcome(data: unknown, kind: SignedInput["kind"], canBindPhone: boolean): SignedOutcome {
  const failed = { result: "error" as const, held: null, phoneHeld: false };
  if (!data || typeof data !== "object" || Array.isArray(data)) return failed;
  const row = data as Record<string, unknown>;
  if (row.result === "duplicate") return { result: "duplicate" };
  if (kind === "start") {
    return row.result === "restored" || row.result === "noop" || row.result === "ignored" ? { result: row.result } : failed;
  }
  if (row.result === "held" && count(row.held)) {
    const phoneHeld = canBindPhone && row.phone_held === true && row.held > 0
      && count(row.clients) && count(row.prospects) && row.clients + row.prospects <= row.held
      && typeof row.assigned === "boolean" && typeof row.audit_failed === "boolean";
    return { result: "error", held: row.held, phoneHeld };
  }
  if (row.result !== "recorded" || row.held !== 0 || !count(row.clients) || !count(row.prospects)
    || typeof row.assigned !== "boolean" || typeof row.audit_failed !== "boolean") return failed;
  return { result: "recorded", assigned: row.assigned, clients: row.clients, prospects: row.prospects, auditFailed: row.audit_failed };
}

// Security: fall back only when 0738 is absent, never when the signed call fails.
export async function recordSignedSmsKeyword(admin: SupabaseClient, input: SignedInput): Promise<SignedOutcome> {
  const mode = ledgerPhoneMode(input.phone);
  const sender = input.kind === "stop" ? stopSender(input.sender) : input.sender;
  const receiver = normalizePhoneForSms(sender);
  const args = {
    p_sender: sender,
    p_phone: input.phone,
    p_kind: input.kind,
    p_message_sid: input.messageSid,
    p_owner: input.account.owner,
    p_account_sid: input.account.owner === "hone" ? input.account.accountSid : null,
    p_shared: receiver !== null && isSharedNumber(receiver),
    ...(mode.ok && mode.hashed ? mode.hashed : { p_phone_hashes: null, p_active_key_id: null, p_key_ids: null }),
  };
  const canBindPhone = /^[A-Za-z0-9]{2,64}$/.test(input.messageSid ?? "") && Boolean(args.p_phone_hashes?.length);
  const write = await rpcAcrossStackSignatures(admin, "record_signed_sms_keyword", [args]);
  if (write.ok) return signedOutcome(write.data, input.kind, canBindPhone);
  if (write.notApplied) return { result: "legacy" };
  if (input.kind === "stop") {
    // Security: after a lost response this operation can only hold. A committed SID cannot be stamped again.
    const hold = await rpcAcrossStackSignatures(admin, "record_signed_sms_keyword", [{ ...args, p_kind: "hold" }]);
    if (hold.ok) {
      const result = signedOutcome(hold.data, "stop", canBindPhone);
      if (result.result === "error") return result;
    }
  }
  return { result: "error", held: null, phoneHeld: false };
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
  const pilot = input.wordingVersion.startsWith("appointment_sms_pilot");
  if (pilot) {
    const mask = pilotConsentMask(input.wordingVersion);
    if (!mask || input.source !== "public_booking" ||
        Boolean(mask & 1) !== input.purposes.includes("appointment_confirmations") ||
        Boolean(mask & 6) !== input.purposes.includes("appointment_reminders") ||
        input.purposes.length !== Number(Boolean(mask & 1)) + Number(Boolean(mask & 6))) {
      return { ok: false, code: null };
    }
  }
  const before0426 = {
    p_studio_id: input.studioId,
    p_client_id: input.clientId,
    p_agreed_phone: input.agreedPhone,
    p_purposes: [...input.purposes],
    p_wording_text: input.wordingText,
    p_wording_version: input.wordingVersion,
  };
  // Security: only a booking may step down to 0409's form, which can only write source public_booking.
  const signatures = !pilot && input.source === "public_booking" ? [{ ...before0426, p_source: input.source }, before0426] : [{ ...before0426, p_source: input.source }];
  const r = await rpcAcrossStackSignatures(admin, "record_sms_consent", signatures);
  if (!r.ok) {
    return !pilot && r.notApplied && input.source === "public_booking" ? { ok: false, code: r.code, notApplied: true } : { ok: false, code: r.code };
  }
  if (pilot && r.data !== input.purposes.length) return { ok: false, code: null };
  return { ok: true, rows: typeof r.data === "number" ? r.data : 0 };
}

export async function readStopEventState(
  admin: SupabaseClient,
  messageSid: string,
  phone: string,
): Promise<{ ok: true; state: { occurredAt: string; lifted: boolean } | null } | { ok: false }> {
  const mode = ledgerPhoneMode(phone);
  if (!mode.ok) return { ok: false };
  try {
    const base = { p_message_sid: messageSid };
    const r = await rpcAcrossStackSignatures(admin, "sms_stop_event_state", mode.hashed ? [{ ...base, p_phone_hashes: mode.hashed.p_phone_hashes, p_phone: phone }, base] : [base]);
    if (!r.ok) return { ok: false };
    const data = r.data;
    if (data === null || data === undefined) return { ok: true, state: null };
    const d = data as Record<string, unknown>;
    if (typeof d.occurred_at !== "string" || typeof d.lifted !== "boolean") return { ok: false };
    return { ok: true, state: { occurredAt: d.occurred_at, lifted: d.lifted } };
  } catch {
    return { ok: false };
  }
}

export type StopHoldWrite = { ok: true; held: number } | { ok: false; notApplied?: true };

export async function recordSmsStopHolds(
  admin: SupabaseClient,
  input: { messageSid: string | null; heldAt: string; clientIds: ReadonlyArray<string>; entryIds: ReadonlyArray<string> },
): Promise<StopHoldWrite> {
  try {
    const { data, error } = await admin.rpc("record_sms_stop_holds", {
      p_message_sid: input.messageSid,
      p_held_at: input.heldAt,
      p_client_ids: [...input.clientIds],
      p_entry_ids: [...input.entryIds],
    });
    if (error) return smsStackObjectAbsent(error, "record_sms_stop_holds") ? { ok: false, notApplied: true } : { ok: false };
    return typeof data === "number" ? { ok: true, held: data } : { ok: false };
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
  const mode = ledgerPhoneMode(to);
  if (!mode.ok) return;
  const base = { p_sender: await providerStopSender(admin, to, sender), p_phone: to };
  await rpcAcrossStackSignatures(admin, "record_sms_provider_stop", mode.hashed ? [{ ...base, ...mode.hashed }, base] : [base]);
}

// Security: on the shared number an opt-out that Hone never saw counts as old, so no START lifts it.
async function providerStopSender(admin: SupabaseClient, phone: string, sender: string | null): Promise<string | null> {
  if (!sharedNumberStaysSilent(sender)) return sender;
  const read = await readSmsPermissionFacts(admin, null, phone);
  return read.ok && sender !== null && stopBlocks(read.facts.keywords.filter((k) => k.sender === sender), sender) ? sender : null;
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
      .select("id, studio_id, sms_consent_at, sms_opted_out_at, sms_opt_out_source, archived_at")
      .eq("sms_phone", e164)
      .limit(200);
    if (error || !Array.isArray(data)) return { ok: false };
    const rows = data as Array<{
      id: string;
      studio_id: string;
      sms_consent_at: string | null;
      sms_opted_out_at: string | null;
      sms_opt_out_source: string | null;
      archived_at: string | null;
    }>;
    let resumes = false;
    let rowStampStands = false;
    const switches = new Map<string, ConsentGateInput["studio"]>();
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
        sendsFromThisNumber.set(row.studio_id, resolved.ok && resolved.senderE164 === sender
          && isSmsDestinationInScope(e164, smsDestinationScope(resolved)));
      }
      if (!sendsFromThisNumber.get(row.studio_id)) continue;
      let studio = switches.get(row.studio_id);
      if (!studio) {
        const settings = await admin.from("studios")
          .select("id,send_confirmation_sms,send_24h_sms_reminders,send_2h_sms_reminders")
          .eq("id", row.studio_id).maybeSingle();
        if (settings.error || settings.data?.id !== row.studio_id) return { ok: false };
        studio = settings.data;
        switches.set(row.studio_id, studio);
      }
      for (const smsType of ["confirmation", "reminder_24h", "reminder_2h"] as const) {
        if (!passesConsentGate({ studio, client: {
          phone: e164, sms_consent_at: row.sms_consent_at,
          sms_opted_out_at: row.sms_opted_out_at, sms_opt_out_source: row.sms_opt_out_source,
        }, smsType }).ok) continue;
        const purpose = purposeForSmsType(smsType);
        if (!resumes && appointmentSendVerdict(facts.facts, { studioId: row.studio_id, purpose, sender, rowStopAt }).ok) {
          const bound = await checkCurrentConsent(admin, { studioId: row.studio_id, phone: e164, clientId: row.id }, purpose, smsType);
          if (!bound.ok && bound.reason === "permission_read_failed") return { ok: false };
          if (bound.ok) resumes = true;
        }
      }
    }
    return { ok: true, resumes, stillBlocked: unknownSenderStopStands(base.facts.keywords) || rowStampStands };
  } catch {
    return { ok: false };
  }
}
