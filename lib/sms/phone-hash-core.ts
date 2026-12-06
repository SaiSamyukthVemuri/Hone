import { createHmac } from "node:crypto";
import { normalizePhoneForSms } from "./phone";

// ===========================================================================
// HON-93 / 0423 -- the keyed hash of the phone number the STOP/START ledger retains
// ===========================================================================
//
// `sms_keyword_events` keeps every STOP and START for good, so the client's phone number is stored as HMAC-SHA-256(key, PREFIX + E.164)
// instead of in the clear. This is the ONE module that hashes a number: the send path, the inbound route, the 21610 recorder, the removal
// lookup and the backfill all call it, so no caller can drift. The database never sees a key; it compares the hashes this module hands it.
//
// THE KEY. `SMS_PHONE_HASH_KEYS` is a JSON map { "<key id>": "<32 random bytes, base64>" } of EVERY key still in use, and
// `SMS_PHONE_HASH_ACTIVE_KEY` names the one new rows are written with. A key is only ever ADDED (an HMAC cannot be re-keyed without the
// number, which is no longer held), a lookup hashes under EVERY key so a STOP written under k1 is still found once k2 is active, and a
// missing or malformed key REFUSES: nothing here ever falls back to storing or matching a plaintext number. Losing a key loses the
// opt-outs hashed under it, so SMS stays off until the owner decides (docs: hon93/KEYED-HASH-PLAN.md).
//
// Nothing here logs a number, a hash or a key, and a refusal carries a reason code only.
//
// This file is PURE (no server-only marker, no I/O beyond reading the environment it is handed) so the operator backfill script loads the very
// same code the send path runs. The app imports it through lib/sms/phone-hash.ts, which adds the server-only marker.
// ===========================================================================

/** Domain separation: the same key can never produce a hash that means something elsewhere. A change is a new version, never an edit. */
export const PHONE_HASH_DOMAIN = "hone:sms-keyword-ledger:v1:";

const KEY_ID = /^[a-z0-9_-]{1,32}$/;
const KEY_BYTES = 32;

// The two SYNTHETIC keys the repository's tests use (tests/stubs/sms-hash-test-env.ts) are published, so they are no secret. A deployed
// environment (Vercel production or preview) must never hold a ledger under one: refuse, fail closed, naming no value.
const PUBLISHED_TEST_KEYS: ReadonlyArray<Buffer> = [Buffer.alloc(KEY_BYTES, 0x11), Buffer.alloc(KEY_BYTES, 0x22)];

export type PhoneHashKeyring = {
  activeKeyId: string;
  keys: ReadonlyArray<{ id: string; key: Buffer }>;
};
export type KeyringRefusal = "keyring_missing" | "keyring_malformed" | "active_key_unknown" | "test_key_refused";
export type KeyringLoad = { ok: true; keyring: PhoneHashKeyring } | { ok: false; reason: KeyringRefusal };

type Env = Readonly<Record<string, string | undefined>>;

/** Reads the keyring from the environment. Never throws; a refusal names a class of problem, never a value. */
export function loadPhoneHashKeyring(env: Env = process.env): KeyringLoad {
  const rawKeys = env.SMS_PHONE_HASH_KEYS;
  const active = env.SMS_PHONE_HASH_ACTIVE_KEY;
  if (!rawKeys || !rawKeys.trim() || !active || !active.trim()) return { ok: false, reason: "keyring_missing" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawKeys);
  } catch {
    return { ok: false, reason: "keyring_malformed" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false, reason: "keyring_malformed" };
  const keys: Array<{ id: string; key: Buffer }> = [];
  for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!KEY_ID.test(id) || typeof value !== "string") return { ok: false, reason: "keyring_malformed" };
    const key = Buffer.from(value, "base64");
    // strict: the value must be canonical base64 of exactly 32 bytes (Buffer.from silently drops junk)
    if (key.length !== KEY_BYTES || key.toString("base64") !== value) return { ok: false, reason: "keyring_malformed" };
    keys.push({ id, key });
  }
  if (keys.length === 0) return { ok: false, reason: "keyring_malformed" };
  if ((env.VERCEL_ENV === "production" || env.VERCEL_ENV === "preview") && keys.some((k) => PUBLISHED_TEST_KEYS.some((t) => t.equals(k.key)))) {
    return { ok: false, reason: "test_key_refused" };
  }
  if (!keys.some((k) => k.id === active)) return { ok: false, reason: "active_key_unknown" };
  return { ok: true, keyring: { activeKeyId: active, keys } };
}

/** The hex HMAC of an E.164 number under one key. */
export function hashPhoneUnderKey(key: Buffer, e164: string): string {
  return createHmac("sha256", key).update(`${PHONE_HASH_DOMAIN}${e164}`).digest("hex");
}

/** The arguments every ledger command takes besides the plaintext number (which the other tables still need). */
export type LedgerPhoneArgs = {
  /** A hash of the number under EVERY key in the keyring (empty when the number is not addressable). */
  p_phone_hashes: Array<{ key_id: string; hash: string }>;
  /** The key new rows are written with. */
  p_active_key_id: string;
  /** Every key id in the keyring: SQL refuses (fail closed) when the table holds a row hashed under a key not listed here. */
  p_key_ids: string[];
};

export type LedgerPhoneArgsResult = { ok: true; args: LedgerPhoneArgs } | { ok: false; reason: KeyringRefusal };

/**
 * The hashes for one phone, as the ledger commands take them. The number is normalised with the one phone law the rest of SMS uses, so
 * every written form of a number hashes to one value. `{ ok: false }` when the keyring is unusable: the caller must not send, and must
 * not record anything (an inbound STOP answers 500 so the provider retries).
 */
export function ledgerPhoneArgs(rawPhone: string, env: Env = process.env): LedgerPhoneArgsResult {
  const loaded = loadPhoneHashKeyring(env);
  if (!loaded.ok) return loaded;
  const { keyring } = loaded;
  const e164 = normalizePhoneForSms(rawPhone);
  return {
    ok: true,
    args: {
      p_phone_hashes: e164 ? keyring.keys.map((k) => ({ key_id: k.id, hash: hashPhoneUnderKey(k.key, e164) })) : [],
      p_active_key_id: keyring.activeKeyId,
      p_key_ids: keyring.keys.map((k) => k.id),
    },
  };
}
