import "server-only";
import { ledgerPhoneArgs } from "./phone-hash";
import type { WaitlistLift } from "./phone-suppression-lookup";

// ===========================================================================
// HON-93 / 0428: the ONLY caller of the waitlist re-consent commands (source guard:
// tests/source-guards/waitlist-sms-reconsent-guard.test.ts). The lift itself is decided in SQL; this file hashes the entry's number
// under every key the application holds (lib/sms/phone-hash.ts, the keyword ledger's keyring), passes it, and translates the answer.
//
// FAIL CLOSED. No usable keyring, an RPC error, or an answer this file does not recognise is "no lift" / "error", never a lift.
// PII. Nothing here logs a number, a hash, a nonce or an entry id. The number is never stored by 0428: only its keyed hashes are.
// ===========================================================================

type Db = { rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> };

const bytea = (buf: Buffer) => `\\x${buf.toString("hex")}`;

function hashes(phone: string) {
  const r = ledgerPhoneArgs(phone);
  return r.ok && r.args.p_phone_hashes.length > 0 ? r.args : null;
}

export type ReconsentEntry = { entryId: string; phone: string };

/** The entry a link or an email is about, and its number AS STORED. One of entryId / invitationId. */
export async function readReconsentEntry(
  db: Db,
  scope: { studioId: string; entryId?: string; invitationId?: string },
): Promise<ReconsentEntry | null> {
  try {
    const { data, error } = await db.rpc("waitlist_sms_reconsent_entry", {
      p_studio_id: scope.studioId,
      p_entry_id: scope.entryId ?? null,
      p_invitation_id: scope.invitationId ?? null,
    });
    const row = (Array.isArray(data) ? data[0] : data) as { entry_id?: unknown; phone?: unknown } | null;
    if (error || !row || typeof row.entry_id !== "string" || typeof row.phone !== "string" || !row.phone) return null;
    return { entryId: row.entry_id, phone: row.phone };
  } catch {
    return null;
  }
}

export type ReconsentState =
  | { ok: true; liftable: boolean; lifted: boolean; clearedRowIds: string[]; paused: boolean; nonceUsed: boolean }
  | { ok: false };

export async function readReconsentState(
  db: Db,
  input: { studioId: string; entryId: string; phone: string; nonceHash?: Buffer },
): Promise<ReconsentState> {
  const h = hashes(input.phone);
  if (!h) return { ok: false };
  try {
    const { data, error } = await db.rpc("waitlist_sms_reconsent_state", {
      p_studio_id: input.studioId,
      p_entry_id: input.entryId,
      p_phone_hashes: h.p_phone_hashes,
      p_key_ids: h.p_key_ids,
      p_nonce_hash: input.nonceHash ? bytea(input.nonceHash) : null,
    });
    const s = data as Record<string, unknown> | null;
    if (
      error ||
      !s ||
      typeof s.liftable !== "boolean" ||
      typeof s.lifted !== "boolean" ||
      typeof s.paused !== "boolean" ||
      typeof s.nonce_used !== "boolean" ||
      !Array.isArray(s.cleared_row_ids) ||
      !s.cleared_row_ids.every((id) => typeof id === "string")
    ) {
      return { ok: false };
    }
    return {
      ok: true,
      liftable: s.liftable,
      lifted: s.lifted,
      clearedRowIds: s.cleared_row_ids as string[],
      paused: s.paused,
      nonceUsed: s.nonce_used,
    };
  } catch {
    return { ok: false };
  }
}

export const BEGIN_RESULTS = ["ok", "used", "paused", "not_liftable", "already_on", "rate_limited", "invalid_input"] as const;
export type BeginResult = (typeof BEGIN_RESULTS)[number] | "error";

/** Before a code is sent: the SQL gate (pause, liftable, single use, limits) and the STOP watermark. */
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
  "not_liftable",
  // Sam, 7 Dec 2026: the studio has no approved sending number, or the wording shown does not contain the one it has now
  "no_sender",
  "sender_changed",
  "invalid_input",
] as const;
export type RecordResult = (typeof RECORD_RESULTS)[number] | "error";

/** The one writer of the verified agreement, after the provider approved the code. */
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

/** The lift for one waitlist text, with whether the entry's OWN stamp is among the cleared rows. */
export type WaitlistEntryLift = WaitlistLift & { entryStampCleared: boolean };

/**
 * For the two waitlist send paths: the lift for the entry the text is about. EVERY call is a fresh SQL assessment, never a cached one
 * (Codex P1 on #2015): the final phone-wide lookup calls it AFTER its own ledger read, so a STOP that committed since an earlier check
 * is seen by this assessment too, and the lift is refused. Called only when something suppresses. Any failure is "not lifted".
 */
export function waitlistLiftReader(
  db: Db,
  scope: { studioId: string; entryId?: string; invitationId?: string },
): () => Promise<WaitlistEntryLift> {
  const none: WaitlistEntryLift = { ok: false, entryStampCleared: false };
  return () =>
    (async (): Promise<WaitlistEntryLift> => {
      const entry = await readReconsentEntry(db, scope);
      if (!entry) return none;
      const s = await readReconsentState(db, { studioId: scope.studioId, entryId: entry.entryId, phone: entry.phone });
      if (!s.ok || !s.lifted) return { ok: true, lifted: false, clearedRowIds: [], entryStampCleared: false };
      return { ok: true, lifted: true, clearedRowIds: s.clearedRowIds, entryStampCleared: s.clearedRowIds.includes(entry.entryId) };
    })().catch(() => none);
}
