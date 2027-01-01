import { createHmac } from "node:crypto";
import { normalizePhoneForSms } from "./phone";


export const PHONE_HASH_DOMAIN = "hone:sms-keyword-ledger:v1:";

const KEY_ID = /^[a-z0-9_-]{1,32}$/;
const KEY_BYTES = 32;

const PUBLISHED_TEST_KEYS: ReadonlyArray<Buffer> = [Buffer.alloc(KEY_BYTES, 0x11), Buffer.alloc(KEY_BYTES, 0x22)];

export type PhoneHashKeyring = {
  activeKeyId: string;
  keys: ReadonlyArray<{ id: string; key: Buffer }>;
};
export type KeyringRefusal = "keyring_missing" | "keyring_malformed" | "active_key_unknown" | "test_key_refused";
export type KeyringLoad = { ok: true; keyring: PhoneHashKeyring } | { ok: false; reason: KeyringRefusal };

type Env = Readonly<Record<string, string | undefined>>;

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

export function hashPhoneUnderKey(key: Buffer, e164: string): string {
  return createHmac("sha256", key).update(`${PHONE_HASH_DOMAIN}${e164}`).digest("hex");
}

export type LedgerPhoneArgs = {
  p_phone_hashes: Array<{ key_id: string; hash: string }>;
  p_active_key_id: string;
  p_key_ids: string[];
};

export type LedgerPhoneArgsResult = { ok: true; args: LedgerPhoneArgs } | { ok: false; reason: KeyringRefusal };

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

export type LedgerPhoneMode = { ok: true; hashed: LedgerPhoneArgs | null } | { ok: false; reason: Exclude<KeyringRefusal, "keyring_missing"> };

export function ledgerPhoneMode(rawPhone: string, env: Env = process.env): LedgerPhoneMode {
  const r = ledgerPhoneArgs(rawPhone, env);
  if (r.ok) return { ok: true, hashed: r.args };
  if (r.reason === "keyring_missing" && !env.SMS_PHONE_HASH_KEYS && !env.SMS_PHONE_HASH_ACTIVE_KEY) return { ok: true, hashed: null };
  return { ok: false, reason: r.reason === "keyring_missing" ? "keyring_malformed" : r.reason };
}
