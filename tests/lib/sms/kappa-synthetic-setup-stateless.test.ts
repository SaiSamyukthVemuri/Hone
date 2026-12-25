import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkOwnerTestVerification, consumeOwnerTestVerification, pickerVerificationProvider, startOwnerTestVerification } from "@/lib/sms/test-phone-verification";
import { fakeSmsProvisioningProvider } from "@/lib/sms/provider";
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
import { InMemoryTestVerificationStore } from "./helpers/in-memory-test-verification-store";

const STUDIO = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const OWNER = "44444444-4444-4444-8444-444444444444";
const PHONE = "+14165559999";
const ENV = {
  SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") }),
  SMS_PHONE_HASH_ACTIVE_KEY: "k1",
};
const KEY = "KAPPA_OWNER_ACCEPTANCE";
const who = { studioId: STUDIO, ownerUserId: OWNER };
const search = (p: FakeSmsProvisioningProvider) =>
  p.searchAvailableNumbers({ country: "US", areaCode: null, limit: 25, numberType: "toll_free" }).then((r) => {
    if (!r.ok) throw new Error(r.code);
    return r.candidates.map((c) => c.phoneNumber);
  });

let store: InMemoryTestVerificationStore;
beforeEach(() => {
  store = new InMemoryTestVerificationStore([{ userId: OWNER, studioId: STUDIO }]);
  vi.stubEnv(KEY, "true");
});
afterEach(() => vi.unstubAllEnvs());

const start = (over: { suppressed?: boolean; allowed?: boolean } = {}) =>
  startOwnerTestVerification({
    ...who, store, env: ENV, phone: PHONE,
    provider: pickerVerificationProvider("fake", "ca")!,
    studioMaySend: () => over.allowed ?? true,
    phoneSuppression: async () => ({ ok: true, suppressed: over.suppressed ?? false }),
  });
const check = (verificationId: string, code: string, phone = PHONE) =>
  checkOwnerTestVerification({ ...who, store, env: ENV, phone, verificationId, code, provider: pickerVerificationProvider("fake", "ca")! });

describe("the owner's test number on synthetic Kappa", () => {
  it("is proved when the check runs in another process from the start", async () => {
    const started = await start();
    if (!started.ok) throw new Error(started.reason);
    vi.resetModules();
    const elsewhere = await import("@/lib/sms/test-phone-verification");
    const provider = elsewhere.pickerVerificationProvider("fake", "ca");
    expect(provider).not.toBeNull();
    const checked = await elsewhere.checkOwnerTestVerification({ ...who, store, env: ENV, phone: PHONE, verificationId: started.verificationId, code: "000000", provider: provider! });
    expect(checked).toEqual({ ok: true });
    expect(await consumeOwnerTestVerification({ ...who, store, env: ENV, phone: PHONE, verificationId: started.verificationId })).toEqual({ ok: true });
  });
  it("keeps every real check: wrong code, other phone, STOP, allowlist", async () => {
    const started = await start();
    if (!started.ok) throw new Error(started.reason);
    expect(await check(started.verificationId, "123456")).toEqual({ ok: false, reason: "wrong_code" });
    expect(await check(started.verificationId, "000000", "+14165558888")).toEqual({ ok: false, reason: "not_found" });
    expect(await start({ suppressed: true })).toEqual({ ok: false, reason: "send_failed" });
    expect(await start({ allowed: false })).toEqual({ ok: false, reason: "not_allowlisted" });
    expect(store.rows).toHaveLength(1);
  });
  it("exists only on Kappa, and stops approving when the flag is gone", async () => {
    const held = pickerVerificationProvider("fake", "ca")!;
    vi.stubEnv(KEY, "");
    expect(pickerVerificationProvider("fake", "ca")).toBeNull();
    expect(pickerVerificationProvider(null, "ca")).toBeNull();
    expect(await held.start({ e164: PHONE, studioId: STUDIO })).toBe("unavailable");
    expect(await held.check({ e164: PHONE, studioId: STUDIO }, "000000")).toBe("unavailable");
  });
});

describe("the synthetic number provider on Kappa", () => {
  it("offers each studio its own numbers, the same ones from every process and page", async () => {
    const mine = await search(fakeSmsProvisioningProvider(STUDIO));
    expect(await search(fakeSmsProvisioningProvider(STUDIO))).toEqual(mine);
    expect(new Set(mine).size).toBe(25);
    for (const n of mine) expect(n).toMatch(/^\+1844555\d{4}$/);
    const theirs = await search(fakeSmsProvisioningProvider(OTHER));
    expect(theirs.filter((n) => mine.includes(n))).toEqual([]);
  });
  it("records the same resource ids when a stopped setup resumes in another process", async () => {
    const input = { claimKey: "claim-1", phoneNumber: "+18445550100" };
    const run = async () => {
      const p = fakeSmsProvisioningProvider(STUDIO);
      return [await p.purchaseNumber(input), await p.createMessagingService({ claimKey: "claim-1", serviceLabel: "x" })];
    };
    expect(await run()).toEqual(await run());
  });
  it("keeps the shared scriptable provider everywhere else", () => {
    vi.stubEnv(KEY, "");
    expect(fakeSmsProvisioningProvider(STUDIO)).toBe(fakeSmsProvisioningProvider());
  });
});

describe("synthetic business profile ids", () => {
  const profile = async (resumeCustomerId: string | null) => {
    const r = await new FakeSmsProvisioningProvider().startCustomerProfileInquiry({ primaryProfileSid: "BU" + "0".repeat(32), notificationEmail: "a@example.test", resumeCustomerId });
    if (!r.ok) throw new Error(r.code);
    return r.session.customerId;
  };
  it("a restart never reissues another studio's profile id, and a resumed one is kept", async () => {
    const first = await profile(null);
    const second = await profile(null);
    expect(first).toMatch(/\.customer\.BU[0-9a-f]{32}$/);
    expect(second).not.toBe(first);
    expect(await profile(first)).toBe(first);
  });
});
