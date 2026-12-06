import "server-only";
import { createHmac, randomInt } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadPhoneHashKeyring } from "./phone-hash-core";
import { normalizePhoneForSms } from "./phone";

// HON-93 (Sam, 6 Dec): before the picker sends its test text, the number the owner typed is verified with a one-time code.
//
//   start   -> a six-digit code is sent to the typed number; 0425 records a SHORT-LIVED row holding only HMACs (the number under
//              SMS_PHONE_HASH_KEYS in its own domain, the code likewise), rate-limited per studio and per number, expiring in 10 minutes.
//   check   -> the owner enters the code; a few attempts, then the verification is spent.
//   consume -> the picker uses a verified, unexpired verification for the SAME number exactly once, before any claim or provider call.
//
// Expired rows are purged by the commands themselves. The number in the clear goes only to the code sender and, after consume, to the
// provider's test send; it is stored nowhere. Live code sending is NOT wired here: the sender is injected, and the live one waits for the
// sms-controls lane's outbound allowlist and fence (and the Verify-or-own-path decision).

export const TEST_VERIFICATION_TTL_SECONDS = 600;
export const MAX_STARTS_PER_NUMBER_PER_HOUR = 3;
export const MAX_STARTS_PER_STUDIO_PER_HOUR = 5;
export const MAX_CODE_ATTEMPTS = 5;

const PHONE_DOMAIN = "hone:sms-owner-test-number:v1:";
const CODE_DOMAIN = "hone:sms-owner-test-code:v1:";

type Env = Readonly<Record<string, string | undefined>>;

export type StartResult = "started" | "rate_limited_studio" | "rate_limited_number" | "not_owner" | "invalid_input";
export type CheckResult = "verified" | "wrong_code" | "expired" | "too_many_attempts" | "not_found";
export type ConsumeResult = "consumed" | "not_verified";

/** 0425's three commands. Each answers `error` when the call itself failed. */
export interface TestVerificationStore {
  start(i: { studioId: string; ownerUserId: string; phoneHash: string; hashKeyId: string; codeHash: string }): Promise<
    { result: "started"; verificationId: string } | { result: Exclude<StartResult, "started"> | "error" }
  >;
  check(i: { verificationId: string; studioId: string; ownerUserId: string; phoneHash: string; codeHash: string }): Promise<{ result: CheckResult | "error" }>;
  consume(i: { verificationId: string; studioId: string; ownerUserId: string; phoneHash: string }): Promise<{ result: ConsumeResult | "error" }>;
}

export interface VerificationCodeSender {
  sendCode(i: { to: string; body: string }): Promise<{ ok: boolean }>;
}

/** The HMAC of a number for this purpose only, under the ACTIVE key. Null when no keyring is configured. */
export function testPhoneHash(env: Env, e164: string): { hash: string; keyId: string } | null {
  const ring = loadPhoneHashKeyring(env);
  if (!ring.ok) return null;
  const key = ring.keyring.keys.find((k) => k.id === ring.keyring.activeKeyId)!;
  return { hash: createHmac("sha256", key.key).update(`${PHONE_DOMAIN}${e164}`).digest("hex"), keyId: key.id };
}

function codeHash(env: Env, e164: string, code: string): string | null {
  const ring = loadPhoneHashKeyring(env);
  if (!ring.ok) return null;
  const key = ring.keyring.keys.find((k) => k.id === ring.keyring.activeKeyId)!;
  return createHmac("sha256", key.key).update(`${CODE_DOMAIN}${e164}:${code}`).digest("hex");
}

export const verificationCodeBody = (code: string) => `Your Hone verification code is ${code}. It expires in 10 minutes.`;

export async function startOwnerTestVerification(a: {
  store: TestVerificationStore;
  sender: VerificationCodeSender;
  env: Env;
  studioId: string;
  ownerUserId: string;
  phone: string;
}): Promise<{ ok: true; verificationId: string } | { ok: false; reason: "invalid_number" | "unavailable" | "rate_limited" | "not_owner" | "send_failed" }> {
  const e164 = normalizePhoneForSms(a.phone);
  if (!e164) return { ok: false, reason: "invalid_number" };
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const phone = testPhoneHash(a.env, e164);
  const hashedCode = codeHash(a.env, e164, code);
  if (!phone || !hashedCode) return { ok: false, reason: "unavailable" };
  const started = await a.store.start({ studioId: a.studioId, ownerUserId: a.ownerUserId, phoneHash: phone.hash, hashKeyId: phone.keyId, codeHash: hashedCode });
  if (started.result === "rate_limited_studio" || started.result === "rate_limited_number") return { ok: false, reason: "rate_limited" };
  if (started.result === "not_owner") return { ok: false, reason: "not_owner" };
  if (started.result !== "started") return { ok: false, reason: "unavailable" };
  let sent = false;
  try {
    sent = (await a.sender.sendCode({ to: e164, body: verificationCodeBody(code) })).ok;
  } catch {
    sent = false;
  }
  // An unsent code can never be entered, so the row simply expires; it is never verified.
  if (!sent) return { ok: false, reason: "send_failed" };
  return { ok: true, verificationId: started.verificationId };
}

export async function checkOwnerTestVerification(a: {
  store: TestVerificationStore;
  env: Env;
  studioId: string;
  ownerUserId: string;
  verificationId: string;
  phone: string;
  code: string;
}): Promise<{ ok: true } | { ok: false; reason: Exclude<CheckResult, "verified"> | "invalid_input" | "unavailable" }> {
  const e164 = normalizePhoneForSms(a.phone);
  const code = a.code.trim();
  if (!e164 || !/^\d{6}$/.test(code) || !a.verificationId) return { ok: false, reason: "invalid_input" };
  const phone = testPhoneHash(a.env, e164);
  const hashedCode = codeHash(a.env, e164, code);
  if (!phone || !hashedCode) return { ok: false, reason: "unavailable" };
  const out = await a.store.check({ verificationId: a.verificationId, studioId: a.studioId, ownerUserId: a.ownerUserId, phoneHash: phone.hash, codeHash: hashedCode });
  if (out.result === "verified") return { ok: true };
  if (out.result === "error") return { ok: false, reason: "unavailable" };
  return { ok: false, reason: out.result };
}

export async function consumeOwnerTestVerification(a: {
  store: TestVerificationStore;
  env: Env;
  studioId: string;
  ownerUserId: string;
  verificationId: string;
  phone: string;
}): Promise<{ ok: true } | { ok: false; reason: "not_verified" }> {
  const e164 = normalizePhoneForSms(a.phone);
  const phone = e164 ? testPhoneHash(a.env, e164) : null;
  if (!phone || !a.verificationId) return { ok: false, reason: "not_verified" };
  const out = await a.store.consume({ verificationId: a.verificationId, studioId: a.studioId, ownerUserId: a.ownerUserId, phoneHash: phone.hash });
  return out.result === "consumed" ? { ok: true } : { ok: false, reason: "not_verified" };
}

/** 0425's commands through the service-role client. Any failure is `error`, never a success. */
export function createTestVerificationStore(admin: SupabaseClient): TestVerificationStore {
  const first = (data: unknown) => (Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined);
  return {
    async start(i) {
      const { data, error } = await admin.rpc("start_studio_sms_test_verification", {
        p_studio_id: i.studioId,
        p_owner_user_id: i.ownerUserId,
        p_phone_hash: i.phoneHash,
        p_hash_key_id: i.hashKeyId,
        p_code_hash: i.codeHash,
      });
      const row = first(data);
      if (error || !row) return { result: "error" };
      if (row.result === "started" && typeof row.verification_id === "string") return { result: "started", verificationId: row.verification_id };
      const r = row.result;
      return { result: r === "rate_limited_studio" || r === "rate_limited_number" || r === "not_owner" || r === "invalid_input" ? r : "error" };
    },
    async check(i) {
      const { data, error } = await admin.rpc("check_studio_sms_test_verification", {
        p_verification_id: i.verificationId,
        p_studio_id: i.studioId,
        p_owner_user_id: i.ownerUserId,
        p_phone_hash: i.phoneHash,
        p_code_hash: i.codeHash,
      });
      const r = first(data)?.result;
      if (error) return { result: "error" };
      return { result: r === "verified" || r === "wrong_code" || r === "expired" || r === "too_many_attempts" || r === "not_found" ? r : "error" };
    },
    async consume(i) {
      const { data, error } = await admin.rpc("consume_studio_sms_test_verification", {
        p_verification_id: i.verificationId,
        p_studio_id: i.studioId,
        p_owner_user_id: i.ownerUserId,
        p_phone_hash: i.phoneHash,
      });
      const r = first(data)?.result;
      if (error) return { result: "error" };
      return { result: r === "consumed" ? "consumed" : r === "not_verified" ? "not_verified" : "error" };
    },
  };
}
