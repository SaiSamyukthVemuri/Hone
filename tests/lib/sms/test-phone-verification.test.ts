import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_CODE_ATTEMPTS,
  TEST_VERIFICATION_TTL_SECONDS,
  checkOwnerTestVerification,
  consumeOwnerTestVerification,
  startOwnerTestVerification,
  testPhoneHash,
  type VerificationCodeSender,
} from "@/lib/sms/test-phone-verification";
import { InMemoryTestVerificationStore } from "./helpers/in-memory-test-verification-store";

// HON-93 (Sam, 6 Dec): the number the owner types for the picker's test text is verified first. A one-time code goes to it; only after
// the owner enters that code is the test text allowed. Codes expire (10 min), starts are rate-limited per studio and per number, a code
// has a few tries, and a verification is used once. The phone is never stored: only an HMAC under SMS_PHONE_HASH_KEYS (its own domain),
// and the code only as an HMAC. Fakes only: an in-memory model of 0425's commands and a recording sender.

const STUDIO = "studio-a";
const OWNER = "user-owner-a";
const PHONE = "+14165559999";
const ENV = { SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") }), SMS_PHONE_HASH_ACTIVE_KEY: "k1" };

let store: InMemoryTestVerificationStore;
let sent: Array<{ to: string; body: string }>;
let sender: VerificationCodeSender;

const codeIn = (body: string) => body.match(/\b(\d{6})\b/)?.[1] ?? "";
const start = (over: { phone?: string; studioId?: string; env?: Record<string, string | undefined> } = {}) =>
  startOwnerTestVerification({ store, sender, env: over.env ?? ENV, studioId: over.studioId ?? STUDIO, ownerUserId: OWNER, phone: over.phone ?? PHONE });
const check = (verificationId: string, code: string, phone = PHONE) =>
  checkOwnerTestVerification({ store, env: ENV, studioId: STUDIO, ownerUserId: OWNER, verificationId, phone, code });

beforeEach(() => {
  store = new InMemoryTestVerificationStore([{ userId: OWNER, studioId: STUDIO }]);
  sent = [];
  sender = { sendCode: vi.fn(async (m) => (sent.push(m), { ok: true })) };
});

describe("start: a code goes to the typed number, and nothing about the number is stored in the clear", () => {
  it("sends one six-digit code to the number and stores only HMACs", async () => {
    const out = await start();
    expect(out).toMatchObject({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(PHONE);
    expect(codeIn(sent[0]!.body)).toMatch(/^\d{6}$/);
    const dump = JSON.stringify(store.rows);
    expect(dump).not.toContain("4165559999");
    expect(dump).not.toContain(codeIn(sent[0]!.body));
    expect(store.rows[0]!.phoneHash).toBe(testPhoneHash(ENV, PHONE)!.hash);
  });

  it("the verification hash is domain-separated from the STOP ledger's hash of the same number", async () => {
    const { hashPhoneUnderKey } = await import("@/lib/sms/phone-hash-core");
    expect(testPhoneHash(ENV, PHONE)!.hash).not.toBe(hashPhoneUnderKey(Buffer.alloc(32, 0x5a), PHONE));
  });

  it("no keyring: refused, nothing sent, nothing stored", async () => {
    expect(await start({ env: {} })).toEqual({ ok: false, reason: "unavailable" });
    expect(sent).toEqual([]);
    expect(store.rows).toEqual([]);
  });

  it("a malformed number is refused before anything is stored or sent", async () => {
    expect(await start({ phone: "call me" })).toEqual({ ok: false, reason: "invalid_number" });
    expect(sent).toEqual([]);
  });

  it("a send that fails leaves no usable verification", async () => {
    sender = { sendCode: async () => ({ ok: false }) };
    expect(await start()).toEqual({ ok: false, reason: "send_failed" });
    expect(store.rows.every((r) => r.verifiedAt === null)).toBe(true);
  });
});

describe("rate limits, per studio and per number", () => {
  it("a number gets at most 3 codes an hour", async () => {
    for (let i = 0; i < 3; i += 1) expect((await start()).ok).toBe(true);
    expect(await start()).toEqual({ ok: false, reason: "rate_limited" });
    expect(sent).toHaveLength(3);
  });

  it("a studio gets at most 5 codes an hour, across numbers", async () => {
    for (let i = 0; i < 5; i += 1) expect((await start({ phone: `+1416555000${i}` })).ok).toBe(true);
    expect(await start({ phone: "+14165550009" })).toEqual({ ok: false, reason: "rate_limited" });
  });

  it("the limits free up after the hour", async () => {
    for (let i = 0; i < 3; i += 1) await start();
    store.advance(3601);
    expect((await start()).ok).toBe(true);
  });
});

describe("check: the right code, in time, within the attempts", () => {
  it("the right code verifies", async () => {
    const out = await start();
    if (!out.ok) throw new Error("start");
    expect(await check(out.verificationId, codeIn(sent[0]!.body))).toEqual({ ok: true });
  });

  it("a wrong code does not, and after the last attempt even the right one is refused", async () => {
    const out = await start();
    if (!out.ok) throw new Error("start");
    const right = codeIn(sent[0]!.body);
    const wrong = right === "000000" ? "111111" : "000000";
    for (let i = 0; i < MAX_CODE_ATTEMPTS; i += 1) expect(await check(out.verificationId, wrong)).toEqual({ ok: false, reason: "wrong_code" });
    expect(await check(out.verificationId, right)).toEqual({ ok: false, reason: "too_many_attempts" });
  });

  it("the code for one number does not verify another", async () => {
    const out = await start();
    if (!out.ok) throw new Error("start");
    expect(await check(out.verificationId, codeIn(sent[0]!.body), "+14165550000")).toEqual({ ok: false, reason: "wrong_code" });
  });

  it("a code expires after 10 minutes, and expired rows are purged", async () => {
    expect(TEST_VERIFICATION_TTL_SECONDS).toBe(600);
    const out = await start();
    if (!out.ok) throw new Error("start");
    store.advance(601);
    expect(await check(out.verificationId, codeIn(sent[0]!.body))).toEqual({ ok: false, reason: "expired" });
    store.advance(3600);
    await start({ phone: "+14165550001" });
    expect(store.rows.map((r) => r.id)).not.toContain(out.verificationId);
  });
});

describe("consume: a verified number allows exactly one test text", () => {
  it("consumes once, and only a verified, unexpired verification for the same number", async () => {
    const out = await start();
    if (!out.ok) throw new Error("start");
    const consume = (phone = PHONE) =>
      consumeOwnerTestVerification({ store, env: ENV, studioId: STUDIO, ownerUserId: OWNER, verificationId: out.verificationId, phone });
    expect(await consume()).toEqual({ ok: false, reason: "not_verified" });
    await check(out.verificationId, codeIn(sent[0]!.body));
    expect(await consume("+14165550000")).toEqual({ ok: false, reason: "not_verified" });
    expect(await consume()).toEqual({ ok: true });
    expect(await consume()).toEqual({ ok: false, reason: "not_verified" });
  });

  it("a verification that expired before use cannot be consumed", async () => {
    const out = await start();
    if (!out.ok) throw new Error("start");
    await check(out.verificationId, codeIn(sent[0]!.body));
    store.advance(601);
    expect(await consumeOwnerTestVerification({ store, env: ENV, studioId: STUDIO, ownerUserId: OWNER, verificationId: out.verificationId, phone: PHONE })).toEqual({
      ok: false,
      reason: "not_verified",
    });
  });
});
