import "server-only";
import { ledgerPhoneArgs } from "./phone-hash";
import { smsStackObjectAbsent } from "./stack-objects";


type Db = { rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> };

const bytea = (buf: Buffer) => `\\x${buf.toString("hex")}`;

function hashes(phone: string) {
  const r = ledgerPhoneArgs(phone);
  return r.ok && r.args.p_phone_hashes.length > 0 ? r.args : null;
}

export type ReconsentEntry = { entryId: string; phone: string; smsConsent: boolean };

export async function readReconsentEntry(
  db: Db,
  scope: { studioId: string; entryId?: string; invitationId?: string },
): Promise<ReconsentEntry | null> {
  const r = await readReconsentEntryOrAbsent(db, scope);
  return r === "not_applied" ? null : r;
}

async function readReconsentEntryOrAbsent(
  db: Db,
  scope: { studioId: string; entryId?: string; invitationId?: string },
): Promise<ReconsentEntry | null | "not_applied"> {
  try {
    const { data, error } = await db.rpc("waitlist_sms_reconsent_entry", {
      p_studio_id: scope.studioId,
      p_entry_id: scope.entryId ?? null,
      p_invitation_id: scope.invitationId ?? null,
    });
    if (error && smsStackObjectAbsent(error as never, "waitlist_sms_reconsent_entry")) return "not_applied";
    const row = (Array.isArray(data) ? data[0] : data) as { entry_id?: unknown; phone?: unknown; sms_consent?: unknown } | null;
    if (error || !row || typeof row.entry_id !== "string" || typeof row.phone !== "string" || !row.phone) return null;
    if (typeof row.sms_consent !== "boolean") return null;
    return { entryId: row.entry_id, phone: row.phone, smsConsent: row.sms_consent };
  } catch {
    return null;
  }
}

export type ReconsentState = { ok: true; paused: boolean; nonceUsed: boolean; emailOnly: boolean } | { ok: false; notApplied?: true };

export async function readReconsentState(
  db: Db,
  input: { studioId: string; entryId: string; nonceHash?: Buffer },
): Promise<ReconsentState> {
  try {
    const { data, error } = await db.rpc("waitlist_sms_reconsent_state", {
      p_studio_id: input.studioId,
      p_entry_id: input.entryId,
      p_nonce_hash: input.nonceHash ? bytea(input.nonceHash) : null,
    });
    if (error && smsStackObjectAbsent(error as never, "waitlist_sms_reconsent_state")) return { ok: false, notApplied: true };
    const s = data as Record<string, unknown> | null;
    if (error || !s || typeof s.paused !== "boolean" || typeof s.nonce_used !== "boolean" || typeof s.email_only !== "boolean") {
      return { ok: false };
    }
    return { ok: true, paused: s.paused, nonceUsed: s.nonce_used, emailOnly: s.email_only };
  } catch {
    return { ok: false };
  }
}

export const BEGIN_RESULTS = ["ok", "used", "paused", "not_found", "rate_limited", "invalid_input"] as const;
export type BeginResult = (typeof BEGIN_RESULTS)[number] | "error";

export async function beginReconsent(
  db: Db,
  input: { studioId: string; entryId: string; phone: string; nonceHash: Buffer },
): Promise<BeginResult> {
  const h = hashes(input.phone);
  if (!h) return "error";
  try {
    const { data, error } = await db.rpc("begin_waitlist_sms_reconsent", {
      p_studio_id: input.studioId,
      p_entry_id: input.entryId,
      p_phone_hashes: h.p_phone_hashes,
      p_key_ids: h.p_key_ids,
      p_active_key_id: h.p_active_key_id,
      p_nonce_hash: bytea(input.nonceHash),
    });
    if (error) return "error";
    return (BEGIN_RESULTS as readonly unknown[]).includes(data) ? (data as BeginResult) : "error";
  } catch {
    return "error";
  }
}

export const RECORD_RESULTS = [
  "recorded",
  "used",
  "number_changed",
  "no_attempt",
  "stopped_since",
  "not_found",
  "no_sender",
  "sender_changed",
  "invalid_input",
] as const;
export type RecordResult = (typeof RECORD_RESULTS)[number] | "error";

export async function recordReconsent(
  db: Db,
  input: { studioId: string; entryId: string; storedPhone: string; nonceHash: Buffer; wordingText: string; wordingVersion: string },
): Promise<RecordResult> {
  const h = hashes(input.storedPhone);
  if (!h) return "error";
  try {
    const { data, error } = await db.rpc("record_waitlist_sms_reconsent", {
      p_studio_id: input.studioId,
      p_entry_id: input.entryId,
      p_expected_phone: input.storedPhone,
      p_phone_hashes: h.p_phone_hashes,
      p_key_ids: h.p_key_ids,
      p_active_key_id: h.p_active_key_id,
      p_nonce_hash: bytea(input.nonceHash),
      p_wording_text: input.wordingText,
      p_wording_version: input.wordingVersion,
    });
    if (error) return "error";
    return (RECORD_RESULTS as readonly unknown[]).includes(data) ? (data as RecordResult) : "error";
  } catch {
    return "error";
  }
}

export const EMAIL_ONLY_RESULTS = ["recorded", "used", "number_changed", "not_found", "no_sender", "invalid_input"] as const;
export type EmailOnlyResult = (typeof EMAIL_ONLY_RESULTS)[number] | "error";

export async function recordEmailOnly(
  db: Db,
  input: { studioId: string; entryId: string; storedPhone: string; nonceHash: Buffer; wordingText: string; wordingVersion: string },
): Promise<EmailOnlyResult> {
  const h = hashes(input.storedPhone);
  if (!h) return "error";
  try {
    const { data, error } = await db.rpc("record_waitlist_sms_email_only", {
      p_studio_id: input.studioId,
      p_entry_id: input.entryId,
      p_expected_phone: input.storedPhone,
      p_phone_hashes: h.p_phone_hashes,
      p_key_ids: h.p_key_ids,
      p_active_key_id: h.p_active_key_id,
      p_nonce_hash: bytea(input.nonceHash),
      p_wording_text: input.wordingText,
      p_wording_version: input.wordingVersion,
    });
    if (error) return "error";
    return (EMAIL_ONLY_RESULTS as readonly unknown[]).includes(data) ? (data as EmailOnlyResult) : "error";
  } catch {
    return "error";
  }
}

export type WaitlistTextChoice = { ok: true; emailOnly: boolean; agreementSender?: string } | { ok: false };

async function readTextsAgreementSender(db: Db, scope: { studioId: string; entryId: string }): Promise<{ ok: true; sender: string | null } | { ok: false }> {
  const { data, error } = await db.rpc("waitlist_sms_texts_agreement_sender", { p_studio_id: scope.studioId, p_entry_id: scope.entryId });
  if (error && smsStackObjectAbsent(error as never, "waitlist_sms_texts_agreement_sender")) return { ok: true, sender: null };
  if (error || (data !== null && typeof data !== "string")) return { ok: false };
  return { ok: true, sender: data };
}

export function waitlistTextChoiceReader(
  db: Db,
  scope: { studioId: string; entryId?: string; invitationId?: string },
): () => Promise<WaitlistTextChoice> {
  return () =>
    (async (): Promise<WaitlistTextChoice> => {
      // Constraint: before 0428 no choice can exist; only its missing reader means none, other errors fail closed.
      const entry = await readReconsentEntryOrAbsent(db, scope);
      if (entry === "not_applied") return { ok: true, emailOnly: false };
      if (!entry) return { ok: false };
      const s = await readReconsentState(db, { studioId: scope.studioId, entryId: entry.entryId });
      if (!s.ok) return s.notApplied ? { ok: true, emailOnly: false } : { ok: false };
      if (s.emailOnly) return { ok: true, emailOnly: true };
      const agreed = await readTextsAgreementSender(db, { studioId: scope.studioId, entryId: entry.entryId });
      if (!agreed.ok) return { ok: false };
      if (agreed.sender === "email_only") return { ok: true, emailOnly: true };
      return agreed.sender === null ? { ok: true, emailOnly: false } : { ok: true, emailOnly: false, agreementSender: agreed.sender };
    })().catch((): WaitlistTextChoice => ({ ok: false }));
}
