import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  TEST_VERIFICATION_TTL_SECONDS,
  checkOwnerTestVerification,
  consumeOwnerTestVerification,
  startOwnerTestVerification,
  testPhoneHash, type TestVerificationStore } from "@/lib/sms/test-phone-verification";
import type { MobileVerificationProvider, VerificationCheckOutcome, VerificationStartOutcome } from "@/lib/waitlist/mobile-verification/types";
import { InMemoryTestVerificationStore } from "./helpers/in-memory-test-verification-store";
const STUDIO = "studio-a";
const OWNER = "user-owner-a";
const PHONE = "+14165559999";
const ENV = { SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") }), SMS_PHONE_HASH_ACTIVE_KEY: "k1" };
class FakeVerify implements MobileVerificationProvider {
  starts: string[] = [];
  checks: Array<{ e164: string; code: string }> = [];
  startOutcome: VerificationStartOutcome = "started";
  checkOutcome: VerificationCheckOutcome = "approved";
  async start(d: { e164: string }) {
    this.starts.push(d.e164);
    return this.startOutcome;
  }
  async check(d: { e164: string }, code: string) {
    this.checks.push({ e164: d.e164, code });
    return this.checkOutcome;
  }
}
let store: InMemoryTestVerificationStore;
let verify: FakeVerify;
let allowed: boolean;
let suppression: { ok: true; suppressed: boolean } | { ok: false } | "throws";
let suppressionReads: string[];
const start = (over: { phone?: string; studioId?: string; env?: Record<string, string | undefined> } = {}) =>
  startOwnerTestVerification({
    store,
    provider: verify,
    studioMaySend: () => allowed,
    phoneSuppression: async (e164: string) => {
      suppressionReads.push(e164);
      if (suppression === "throws") throw new Error("read failed");
      return suppression;
    },
    env: over.env ?? ENV,
    studioId: over.studioId ?? STUDIO,
    ownerUserId: OWNER,
    phone: over.phone ?? PHONE,
  });
const check = (verificationId: string, code = "123456", phone = PHONE) =>
  checkOwnerTestVerification({ store, provider: verify, env: ENV, studioId: STUDIO, ownerUserId: OWNER, verificationId, phone, code });
const consume = (verificationId: string, phone = PHONE) =>
  consumeOwnerTestVerification({ store, env: ENV, studioId: STUDIO, ownerUserId: OWNER, verificationId, phone });
const id = (r: Awaited<ReturnType<typeof start>>) => (r.ok ? r.verificationId : "");
beforeEach(() => {
  store = new InMemoryTestVerificationStore([{ userId: OWNER, studioId: STUDIO }]);
  verify = new FakeVerify();
  allowed = true;
  suppression = { ok: true, suppressed: false };
  suppressionReads = [];
});
describe("start: Verify sends the code; Hone stores only the number's HMAC", () => {
  it("review P2: a number that sent STOP gets no code, and nothing is stored or counted", async () => {
    suppression = { ok: true, suppressed: true };
    expect(await start()).toEqual({ ok: false, reason: "send_failed" });
    expect(suppressionReads).toEqual([PHONE]);
    expect(verify.starts).toEqual([]);
    expect(store.rows).toEqual([]);
  });
  it.each([["unreadable", { ok: false } as const], ["throws", "throws" as const]])(
    "review P2: when STOP state is %s, no code is sent (fail closed)",
    async (_n, answer) => {
      suppression = answer;
      expect(await start()).toEqual({ ok: false, reason: "unavailable" });
      expect(verify.starts).toEqual([]);
      expect(store.rows).toEqual([]);
    },
  );
  it("asks Verify to start for the typed number and stores no number and no code", async () => {
    const r = await start({ phone: "+1 (416) 555-9999" });
    expect(r.ok).toBe(true);
    expect(verify.starts).toEqual([PHONE]);
    expect(store.rows).toHaveLength(1);
    expect(JSON.stringify(store.rows)).not.toMatch(/416|5559999/);
    expect(Object.keys(store.rows[0]).filter((k) => /code|attempt/i.test(k))).toEqual([]);
    expect(store.rows[0].phoneHash).toBe(testPhoneHash(ENV, PHONE)!.hash);
  });
  it("domain-separated from the STOP ledger's hash of the same number", async () => {
    const { hashPhoneUnderKey } = await import("@/lib/sms/phone-hash-core");
    expect(testPhoneHash(ENV, PHONE)!.hash).not.toBe(hashPhoneUnderKey(Buffer.alloc(32, 0x5a), PHONE));
  });
  it("a studio that may not text: refused before anything is stored or started", async () => {
    allowed = false;
    expect(await start()).toEqual({ ok: false, reason: "not_allowlisted" });
    expect(store.rows).toEqual([]);
    expect(verify.starts).toEqual([]);
  });
  it("the gate may answer asynchronously (the studio pause is a database read); a paused studio is refused the same way", async () => {
    const r = await startOwnerTestVerification({
      store, provider: verify, studioMaySend: async () => false, phoneSuppression: async () => ({ ok: true, suppressed: false }), env: ENV, studioId: STUDIO, ownerUserId: OWNER, phone: PHONE,
    });
    expect(r).toEqual({ ok: false, reason: "not_allowlisted" });
    expect(store.rows).toEqual([]);
    expect(verify.starts).toEqual([]);
    const ok = await startOwnerTestVerification({
      store, provider: verify, studioMaySend: async () => true, phoneSuppression: async () => ({ ok: true, suppressed: false }), env: ENV, studioId: STUDIO, ownerUserId: OWNER, phone: PHONE,
    });
    expect(ok.ok).toBe(true);
  });
  it("a gate that throws fails closed: refused, nothing stored or started", async () => {
    const r = await startOwnerTestVerification({
      store, provider: verify, studioMaySend: async () => { throw new Error("pause read failed"); }, phoneSuppression: async () => ({ ok: true, suppressed: false }), env: ENV, studioId: STUDIO, ownerUserId: OWNER, phone: PHONE,
    });
    expect(r).toEqual({ ok: false, reason: "not_allowlisted" });
    expect(store.rows).toEqual([]);
    expect(verify.starts).toEqual([]);
  });
  it("no keyring, or a malformed number: refused, nothing stored or started", async () => {
    expect(await start({ env: {} })).toEqual({ ok: false, reason: "unavailable" });
    expect(await start({ phone: "call me" })).toEqual({ ok: false, reason: "invalid_number" });
    expect(store.rows).toEqual([]);
    expect(verify.starts).toEqual([]);
  });
  it.each([
    ["refused", "send_failed"],
    ["unavailable", "unavailable"],
    ["rate_limited", "rate_limited"],
  ] as const)("Verify answers %s: %s, and nothing usable is left", async (outcome, reason) => {
    verify.startOutcome = outcome;
    expect(await start()).toEqual({ ok: false, reason });
    expect(store.rows.every((r) => r.verifiedAt === null)).toBe(true);
  });
});
describe("rate limits, per studio and per number (Hone's own, before Verify's)", () => {
  it("a number gets at most 3 starts an hour; a studio at most 5", async () => {
    for (let i = 0; i < 3; i += 1) expect((await start()).ok).toBe(true);
    expect(await start()).toEqual({ ok: false, reason: "rate_limited" });
    expect((await start({ phone: "+14165550001" })).ok).toBe(true);
    expect((await start({ phone: "+14165550002" })).ok).toBe(true);
    expect(await start({ phone: "+14165550003" })).toEqual({ ok: false, reason: "rate_limited" });
    expect(verify.starts).toHaveLength(5);
    store.advance(3601);
    expect((await start()).ok).toBe(true);
  });
});
describe("check: Verify decides; Hone records only the approval", () => {
  it("approved: the verification is proved, for the number it was started for", async () => {
    const v = id(await start());
    expect(await check(v, " 123456 ")).toEqual({ ok: true });
    expect(verify.checks).toEqual([{ e164: PHONE, code: "123456" }]);
    expect(store.rows[0].verifiedAt).not.toBeNull();
  });
  it.each([
    ["rejected", "wrong_code"],
    ["rate_limited", "too_many_attempts"],
    ["unavailable", "unavailable"],
  ] as const)("Verify answers %s: %s, nothing proved", async (outcome, reason) => {
    const v = id(await start());
    verify.checkOutcome = outcome;
    expect(await check(v)).toEqual({ ok: false, reason });
    expect(store.rows[0].verifiedAt).toBeNull();
  });
  it("an approval for another number does not prove this verification", async () => {
    const v = id(await start());
    expect(await check(v, "123456", "+14165558888")).toEqual({ ok: false, reason: "not_found" });
    expect(store.rows[0].verifiedAt).toBeNull();
  });
  it("past the ten minutes: expired, and Verify is not asked", async () => {
    const v = id(await start());
    store.advance(TEST_VERIFICATION_TTL_SECONDS + 1);
    expect(await check(v)).toEqual({ ok: false, reason: "expired" });
    expect(verify.checks).toEqual([]);
  });
  it("a malformed code is refused before Verify is asked", async () => {
    const v = id(await start());
    for (const code of ["", "12", "abcdef", "1".repeat(11)]) expect(await check(v, code)).toEqual({ ok: false, reason: "invalid_input" });
    expect(verify.checks).toEqual([]);
  });
});
describe("consume: a proved number allows exactly one test text", () => {
  it("once, only when proved and unexpired, only for the same number", async () => {
    const v = id(await start());
    expect(await consume(v)).toEqual({ ok: false, reason: "not_verified" });
    await check(v);
    expect(await consume(v, "+14165558888")).toEqual({ ok: false, reason: "not_verified" });
    expect(await consume(v)).toEqual({ ok: true });
    expect(await consume(v)).toEqual({ ok: false, reason: "not_verified" });
  });
  it("a proof that expired before use cannot be consumed", async () => {
    const v = id(await start());
    await check(v);
    store.advance(TEST_VERIFICATION_TTL_SECONDS + 1);
    expect(await consume(v)).toEqual({ ok: false, reason: "not_verified" });
  });
});
describe("Hone generates and stores no code", () => {
  it("the module has no code generator or code hash; 0429 has no code or attempt column", () => {
    const src = readFileSync("lib/sms/test-phone-verification.ts", "utf8");
    expect(src).not.toMatch(/randomInt|code_hash|codeHash/);
    const sql = readFileSync("supabase/migrations/0429_studio_sms_sender_owner_consents.sql", "utf8");
    const t = sql.slice(sql.indexOf("create table public.studio_sms_sender_test_verifications"));
    expect(t.slice(0, t.indexOf(");"))).not.toMatch(/code|attempts/);
  });
});
describe("every unavailable answer logs one safe reason", () => {
  const logged = async (run: () => Promise<unknown>) => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await run();
      return spy.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
    } finally {
      spy.mockRestore();
    }
  };
  const MALFORMED = { SMS_PHONE_HASH_KEYS: "not json", SMS_PHONE_HASH_ACTIVE_KEY: "k1" };
  const failing = (over: Partial<TestVerificationStore>) => Object.assign(store, over);
  it.each<[string, () => Promise<unknown>, Record<string, unknown>]>([
    ["an unreadable STOP state", async () => { suppression = { ok: false }; await start(); }, { step: "start", reason: "suppression_unreadable" }],
    ["a STOP lookup broken by the key", async () => { suppression = { ok: false }; await start({ env: MALFORMED }); }, { step: "start", reason: "suppression_unreadable", keyring: "keyring_malformed" }],
    ["a malformed key", () => start({ env: MALFORMED }), { step: "start", reason: "hash_key_unusable", keyring: "keyring_malformed" }],
    ["a missing key", () => start({ env: {} }), { step: "start", reason: "hash_key_unusable", keyring: "keyring_missing" }],
    ["a failed write", async () => { failing({ start: async () => ({ result: "error" }) as never }); await start(); }, { step: "start", reason: "store_error" }],
    ["Verify unavailable at start", async () => { verify.startOutcome = "unavailable"; await start(); }, { step: "start", reason: "provider_unavailable" }],
    ["Verify unavailable at check", async () => { const v = id(await start()); verify.checkOutcome = "unavailable"; await check(v); }, { step: "check", reason: "provider_unavailable" }],
    ["a failed read at check", async () => { const v = id(await start()); failing({ pending: async () => ({ result: "error" as const }) }); await check(v); }, { step: "check", reason: "store_error" }],
  ])("%s", async (_name, run, expected) => {
    const lines = await logged(run);
    expect(lines).toHaveLength(1);
    const { event, timestamp, ...rest } = lines[0]!;
    expect(event).toBe("sms_owner_verification_unavailable");
    expect(timestamp).toEqual(expect.any(String));
    expect(rest).toEqual(expected);
    expect(JSON.stringify(rest)).not.toMatch(/\d{4}|[0-9a-f]{16}/);
  });
  it("an ordinary refusal logs nothing", async () => {
    expect(await logged(async () => { suppression = { ok: true, suppressed: true }; await start(); })).toEqual([]);
    expect(await logged(() => start({ phone: "call me" }))).toEqual([]);
  });
});
