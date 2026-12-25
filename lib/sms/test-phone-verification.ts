import "server-only";
import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { liveMobileVerificationArmed, resolveMobileVerificationProvider, syntheticMobileVerificationProvider, type MobileVerificationProvider } from "@/lib/waitlist/mobile-verification";
import { loadPhoneHashKeyring } from "./phone-hash-core";
import { normalizePhoneForSms } from "./phone";
import { TEST_CODE_LIMITS } from "./sender-picker-copy";
import type { TwilioAccount } from "./twilio-account";

export const TEST_VERIFICATION_TTL_SECONDS = TEST_CODE_LIMITS.ttlSeconds;
export const MAX_STARTS_PER_NUMBER_PER_HOUR = TEST_CODE_LIMITS.startsPerNumberPerHour;
export const MAX_STARTS_PER_STUDIO_PER_HOUR = 5;

const PHONE_DOMAIN = "hone:sms-owner-test-number:v1:";
const CODE = /^\d{4,10}$/;

type Env = Readonly<Record<string, string | undefined>>;

type Who = { studioId: string; ownerUserId: string };
type Bound = Who & { verificationId: string; phoneHash: string };

export interface TestVerificationStore {
  start(i: Who & { phoneHash: string; hashKeyId: string }): Promise<
    | { result: "started"; verificationId: string }
    | { result: "rate_limited_studio" | "rate_limited_number" | "not_owner" | "invalid_input" | "error" }
  >;
  pending(i: Bound): Promise<{ result: "pending" | "expired" | "not_found" | "error" }>;
  approve(i: Bound): Promise<{ result: "verified" | "expired" | "not_found" | "error" }>;
  consume(i: Bound): Promise<{ result: "consumed" | "not_verified" | "error" }>;
}

export function testPhoneHash(env: Env, e164: string): { hash: string; keyId: string } | null {
  const ring = loadPhoneHashKeyring(env);
  if (!ring.ok) return null;
  const key = ring.keyring.keys.find((k) => k.id === ring.keyring.activeKeyId)!;
  return { hash: createHmac("sha256", key.key).update(`${PHONE_DOMAIN}${e164}`).digest("hex"), keyId: key.id };
}

type UnavailableCause = "suppression_unreadable" | "hash_key_unusable" | "store_error" | "provider_unavailable";

// Security: only fixed codes are logged, never a phone number, hash, key or provider text.
function logUnavailable(step: "start" | "check" | "consume", cause: UnavailableCause, env: Env): void {
  const ring = cause === "suppression_unreadable" || cause === "hash_key_unusable" ? loadPhoneHashKeyring(env) : null;
  console.error(JSON.stringify({
    event: "sms_owner_verification_unavailable",
    step,
    reason: cause,
    ...(ring && !ring.ok ? { keyring: ring.reason } : {}),
    timestamp: new Date().toISOString(),
  }));
}

export type StartFailure = "invalid_number" | "unavailable" | "rate_limited" | "not_owner" | "send_failed" | "not_allowlisted";

// Constraint: code texts go out from the Canadian account only, so a US studio never starts one.
export function pickerVerificationProvider(provisioning: "live" | "fake" | null, account: TwilioAccount | null): MobileVerificationProvider | null {
  if (account !== "ca") return null;
  if (provisioning === "fake") return syntheticMobileVerificationProvider();
  if (provisioning !== "live") return null;
  if (!liveMobileVerificationArmed()) return null;
  return resolveMobileVerificationProvider();
}

async function studioMay(gate: (studioId: string) => boolean | Promise<boolean>, studioId: string): Promise<boolean> {
  try {
    return (await gate(studioId)) === true;
  } catch {
    return false;
  }
}

export async function startOwnerTestVerification(a: {
  store: TestVerificationStore;
  provider: MobileVerificationProvider;
  studioMaySend: (studioId: string) => boolean | Promise<boolean>;
  phoneSuppression: (e164: string) => Promise<{ ok: true; suppressed: boolean } | { ok: false }>;
  env: Env;
  studioId: string;
  ownerUserId: string;
  phone: string;
}): Promise<{ ok: true; verificationId: string } | { ok: false; reason: StartFailure }> {
  const e164 = normalizePhoneForSms(a.phone);
  if (!e164) return { ok: false, reason: "invalid_number" };
  if (!(await studioMay(a.studioMaySend, a.studioId))) return { ok: false, reason: "not_allowlisted" };
  // Security: a phone that sent STOP gets no Verify code (Sam, 7 Dec); an unreadable STOP state fails closed.
  let suppression: { ok: true; suppressed: boolean } | { ok: false };
  try {
    suppression = await a.phoneSuppression(e164);
  } catch {
    suppression = { ok: false };
  }
  if (!suppression.ok) {
    logUnavailable("start", "suppression_unreadable", a.env);
    return { ok: false, reason: "unavailable" };
  }
  if (suppression.suppressed) return { ok: false, reason: "send_failed" };
  const phone = testPhoneHash(a.env, e164);
  if (!phone) {
    logUnavailable("start", "hash_key_unusable", a.env);
    return { ok: false, reason: "unavailable" };
  }
  const started = await a.store.start({ studioId: a.studioId, ownerUserId: a.ownerUserId, phoneHash: phone.hash, hashKeyId: phone.keyId });
  if (started.result === "rate_limited_studio" || started.result === "rate_limited_number") return { ok: false, reason: "rate_limited" };
  if (started.result === "not_owner") return { ok: false, reason: "not_owner" };
  if (started.result !== "started") {
    logUnavailable("start", "store_error", a.env);
    return { ok: false, reason: "unavailable" };
  }
  let outcome: Awaited<ReturnType<MobileVerificationProvider["start"]>>;
  try {
    outcome = await a.provider.start({ e164, studioId: a.studioId });
  } catch {
    outcome = "unavailable";
  }
  if (outcome === "started") return { ok: true, verificationId: started.verificationId };
  if (outcome === "rate_limited") return { ok: false, reason: "rate_limited" };
  if (outcome === "refused") return { ok: false, reason: "send_failed" };
  logUnavailable("start", "provider_unavailable", a.env);
  return { ok: false, reason: "unavailable" };
}

export async function checkOwnerTestVerification(a: {
  store: TestVerificationStore;
  provider: MobileVerificationProvider;
  env: Env;
  studioId: string;
  ownerUserId: string;
  verificationId: string;
  phone: string;
  code: string;
}): Promise<{ ok: true } | { ok: false; reason: "wrong_code" | "too_many_attempts" | "expired" | "not_found" | "invalid_input" | "unavailable" }> {
  const e164 = normalizePhoneForSms(a.phone);
  const code = typeof a.code === "string" ? a.code.trim() : "";
  if (!e164 || !CODE.test(code) || !a.verificationId) return { ok: false, reason: "invalid_input" };
  const phone = testPhoneHash(a.env, e164);
  if (!phone) {
    logUnavailable("check", "hash_key_unusable", a.env);
    return { ok: false, reason: "unavailable" };
  }
  const bound = { verificationId: a.verificationId, studioId: a.studioId, ownerUserId: a.ownerUserId, phoneHash: phone.hash };
  const open = await a.store.pending(bound);
  if (open.result === "error") {
    logUnavailable("check", "store_error", a.env);
    return { ok: false, reason: "unavailable" };
  }
  if (open.result !== "pending") return { ok: false, reason: open.result };
  let outcome: Awaited<ReturnType<MobileVerificationProvider["check"]>>;
  try {
    outcome = await a.provider.check({ e164, studioId: a.studioId }, code);
  } catch {
    outcome = "unavailable";
  }
  if (outcome === "rejected") return { ok: false, reason: "wrong_code" };
  if (outcome === "rate_limited") return { ok: false, reason: "too_many_attempts" };
  if (outcome !== "approved") {
    logUnavailable("check", "provider_unavailable", a.env);
    return { ok: false, reason: "unavailable" };
  }
  const out = await a.store.approve(bound);
  if (out.result === "verified") return { ok: true };
  if (out.result !== "error") return { ok: false, reason: out.result };
  logUnavailable("check", "store_error", a.env);
  return { ok: false, reason: "unavailable" };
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
  if (e164 && !phone) logUnavailable("consume", "hash_key_unusable", a.env);
  if (!phone || !a.verificationId) return { ok: false, reason: "not_verified" };
  const out = await a.store.consume({ verificationId: a.verificationId, studioId: a.studioId, ownerUserId: a.ownerUserId, phoneHash: phone.hash });
  if (out.result === "error") logUnavailable("consume", "store_error", a.env);
  return out.result === "consumed" ? { ok: true } : { ok: false, reason: "not_verified" };
}

export function createTestVerificationStore(admin: SupabaseClient): TestVerificationStore {
  const bound = (i: Bound) => ({ p_verification_id: i.verificationId, p_studio_id: i.studioId, p_owner_user_id: i.ownerUserId, p_phone_hash: i.phoneHash });
  const answer = <R extends string>(res: { data: unknown; error: unknown }, allowed: readonly R[]): { result: R | "error"; row?: Record<string, unknown> } => {
    const row = Array.isArray(res.data) ? (res.data[0] as Record<string, unknown> | undefined) : undefined;
    if (res.error || !row) return { result: "error" };
    return (allowed as readonly unknown[]).includes(row.result) ? { result: row.result as R, row } : { result: "error" };
  };
  const safely = async <T>(run: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await run();
    } catch {
      return fallback;
    }
  };
  return {
    start: (i) =>
      safely(async () => {
        const res = await admin.rpc("start_studio_sms_test_verification", {
          p_studio_id: i.studioId,
          p_owner_user_id: i.ownerUserId,
          p_phone_hash: i.phoneHash,
          p_hash_key_id: i.hashKeyId,
        });
        const out = answer(res, ["started", "rate_limited_studio", "rate_limited_number", "not_owner", "invalid_input"] as const);
        if (out.result !== "started") return { result: out.result };
        return typeof out.row?.verification_id === "string" ? { result: "started" as const, verificationId: out.row.verification_id } : { result: "error" as const };
      }, { result: "error" as const }),
    pending: (i) =>
      safely(async () => ({ result: answer(await admin.rpc("pending_studio_sms_test_verification", bound(i)), ["pending", "expired", "not_found"] as const).result }), {
        result: "error" as const,
      }),
    approve: (i) =>
      safely(async () => ({ result: answer(await admin.rpc("approve_studio_sms_test_verification", bound(i)), ["verified", "expired", "not_found"] as const).result }), {
        result: "error" as const,
      }),
    consume: (i) =>
      safely(async () => ({ result: answer(await admin.rpc("consume_studio_sms_test_verification", bound(i)), ["consumed", "not_verified"] as const).result }), {
        result: "error" as const,
      }),
  };
}
