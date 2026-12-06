import "server-only";
import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { liveMobileVerificationArmed, resolveMobileVerificationProvider, type MobileVerificationProvider } from "@/lib/waitlist/mobile-verification";
import { loadPhoneHashKeyring } from "./phone-hash-core";
import { normalizePhoneForSms } from "./phone";

// HON-93 (Sam, 6 Dec; OPS 6 Dec: Twilio Verify): before the picker sends its test text, the number the owner typed is proved.
//
//   start   -> Hone checks the studio may text and its own rate limits (per studio, per number), records a SHORT-LIVED row holding the
//              number only as an HMAC under SMS_PHONE_HASH_KEYS (its own domain), then asks Twilio Verify to send the code.
//   check   -> Twilio Verify decides whether the code is right (it owns the code, its expiry and its retries). Only an `approved` answer,
//              for the same number, owner and studio, within the ten-minute window, marks the row proved.
//   consume -> the picker uses a proved, unexpired verification for the SAME number exactly once, before any claim or provider call.
//
// Hone generates, sees and stores no code. The provider and the studio gate are injected: the live Verify adapter fences outbound texts
// (outboundSmsFence before any request), and the studio gate (the allowlist and 0427's pause) is checked here, before anything is stored
// or sent. tests/source-guards/sms-verify-and-test-send-controls-guard.test.ts pins both.

export const TEST_VERIFICATION_TTL_SECONDS = 600;
export const MAX_STARTS_PER_NUMBER_PER_HOUR = 3;
export const MAX_STARTS_PER_STUDIO_PER_HOUR = 5;

const PHONE_DOMAIN = "hone:sms-owner-test-number:v1:";
const CODE = /^\d{4,10}$/;

type Env = Readonly<Record<string, string | undefined>>;

type Who = { studioId: string; ownerUserId: string };
type Bound = Who & { verificationId: string; phoneHash: string };

/** 0429's four commands. Each answers `error` when the call itself failed. */
export interface TestVerificationStore {
  start(i: Who & { phoneHash: string; hashKeyId: string }): Promise<
    | { result: "started"; verificationId: string }
    | { result: "rate_limited_studio" | "rate_limited_number" | "not_owner" | "invalid_input" | "error" }
  >;
  /** Whether this verification is open for this number: not proved-and-used, not expired. */
  pending(i: Bound): Promise<{ result: "pending" | "expired" | "not_found" | "error" }>;
  /** Record Verify's approval. */
  approve(i: Bound): Promise<{ result: "verified" | "expired" | "not_found" | "error" }>;
  consume(i: Bound): Promise<{ result: "consumed" | "not_verified" | "error" }>;
}

/** The HMAC of a number for this purpose only, under the ACTIVE key. Null when no keyring is configured. */
export function testPhoneHash(env: Env, e164: string): { hash: string; keyId: string } | null {
  const ring = loadPhoneHashKeyring(env);
  if (!ring.ok) return null;
  const key = ring.keyring.keys.find((k) => k.id === ring.keyring.activeKeyId)!;
  return { hash: createHmac("sha256", key.key).update(`${PHONE_DOMAIN}${e164}`).digest("hex"), keyId: key.id };
}

export type StartFailure = "invalid_number" | "unavailable" | "rate_limited" | "not_owner" | "send_failed" | "not_allowlisted";

/**
 * The Twilio Verify provider for the owner's test-number code: none unless this deployment armed live Verify (its own flag, credentials
 * and Verify Service SID), then the live adapter, which fences every request. Never the fake: it approves a fixed code.
 */
export function pickerVerificationProvider(): MobileVerificationProvider | null {
  if (!liveMobileVerificationArmed()) return null;
  return resolveMobileVerificationProvider();
}

/** Fail closed: only a definite `true` lets a studio text. */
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
  /** The studio allowlist and the studio pause: nothing is stored or sent for a studio that may not text. A throw counts as "may not". */
  studioMaySend: (studioId: string) => boolean | Promise<boolean>;
  env: Env;
  studioId: string;
  ownerUserId: string;
  phone: string;
}): Promise<{ ok: true; verificationId: string } | { ok: false; reason: StartFailure }> {
  const e164 = normalizePhoneForSms(a.phone);
  if (!e164) return { ok: false, reason: "invalid_number" };
  if (!(await studioMay(a.studioMaySend, a.studioId))) return { ok: false, reason: "not_allowlisted" };
  const phone = testPhoneHash(a.env, e164);
  if (!phone) return { ok: false, reason: "unavailable" };
  const started = await a.store.start({ studioId: a.studioId, ownerUserId: a.ownerUserId, phoneHash: phone.hash, hashKeyId: phone.keyId });
  if (started.result === "rate_limited_studio" || started.result === "rate_limited_number") return { ok: false, reason: "rate_limited" };
  if (started.result === "not_owner") return { ok: false, reason: "not_owner" };
  if (started.result !== "started") return { ok: false, reason: "unavailable" };
  let outcome: Awaited<ReturnType<MobileVerificationProvider["start"]>>;
  try {
    outcome = await a.provider.start({ e164 });
  } catch {
    outcome = "unavailable";
  }
  // A start Verify did not accept leaves a row that can never be proved; it still counts against the limits, and expires.
  if (outcome === "started") return { ok: true, verificationId: started.verificationId };
  return { ok: false, reason: outcome === "rate_limited" ? "rate_limited" : outcome === "refused" ? "send_failed" : "unavailable" };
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
  if (!phone) return { ok: false, reason: "unavailable" };
  const bound = { verificationId: a.verificationId, studioId: a.studioId, ownerUserId: a.ownerUserId, phoneHash: phone.hash };
  // Ask Verify only about a verification Hone started, for this number, still in its window.
  const open = await a.store.pending(bound);
  if (open.result === "error") return { ok: false, reason: "unavailable" };
  if (open.result !== "pending") return { ok: false, reason: open.result };
  let outcome: Awaited<ReturnType<MobileVerificationProvider["check"]>>;
  try {
    outcome = await a.provider.check({ e164 }, code);
  } catch {
    outcome = "unavailable";
  }
  if (outcome === "rejected") return { ok: false, reason: "wrong_code" };
  if (outcome === "rate_limited") return { ok: false, reason: "too_many_attempts" };
  if (outcome !== "approved") return { ok: false, reason: "unavailable" };
  const out = await a.store.approve(bound);
  if (out.result === "verified") return { ok: true };
  return { ok: false, reason: out.result === "error" ? "unavailable" : out.result };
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

/** 0429's commands through the service-role client. Any failure is `error`, never a success. Command names stay literal (permission-coverage). */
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
