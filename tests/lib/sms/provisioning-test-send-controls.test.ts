import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEGACY } from "@/tests/fixtures/twilio-accounts";
import { adoptExistingStudioSmsSender } from "@/lib/sms/adoption";
import { provisionStudioSmsSender } from "@/lib/sms/provisioning";
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
import { InMemoryProvisioningStore } from "./helpers/in-memory-provisioning-store";
vi.unmock("@/lib/sms/studio-allowlist");
const STUDIO = "44444444-4444-4444-8444-444444444444";
const OTHER = "55555555-5555-4555-8555-555555555555";
const OWNER = "user-owner";
const NUMBER = "+14165550100";
const MG = "MG" + "b".repeat(32);
const INBOUND = "https://hone.care/api/twilio/inbound-sms";
const STATUS = "https://hone.care/api/twilio/message-status";
let provider: FakeSmsProvisioningProvider;
let store: InMemoryProvisioningStore;
beforeEach(() => {
  provider = new FakeSmsProvisioningProvider({
    preOwnedNumbers: { [NUMBER]: "PN" + "a".repeat(32) },
    accountServices: [{ sid: MG, numbers: [NUMBER], inboundUrl: INBOUND, statusUrl: STATUS }],
  });
  store = new InMemoryProvisioningStore([{ userId: OWNER, studioId: STUDIO, role: "owner" }]);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
const adopt = () =>
  adoptExistingStudioSmsSender({
    store,
    provider,
    studioId: STUDIO,
    studioCreatedAt: "2026-12-22T23:59:59.999Z",
    actorUserId: OWNER,
    country: "CA",
    phoneNumber: NUMBER,
    messagingServiceSid: MG,
    requiredInboundWebhookUrl: INBOUND,
    requiredStatusCallbackUrl: STATUS,
    testDestination: "+14165559999",
    testBody: "Hone adoption test.",
  });
const provision = () =>
  provisionStudioSmsSender({
    store,
    provider,
    studioId: STUDIO,
    studioCreatedAt: "2026-12-22T23:59:59.999Z",
    actorUserId: OWNER,
    country: "CA",
    areaCode: "416",
    phoneNumber: "+14165550777",
    inboundWebhookUrl: INBOUND,
    statusCallbackUrl: STATUS,
    testDestination: "+14165559999",
    serviceLabel: "Studio",
    testBody: "Hone provisioning test.",
    planForPurchase: async () => "ok" as const,
  });
function providerUntouched() {
  for (const [name, n] of Object.entries(provider.calls)) expect(n, name).toBe(0);
  expect(store.live(STUDIO), "no claim was opened").toBeFalsy();
}
describe("the provisioning test send is behind the own-number permission, checked before the claim", () => {
  for (const [label, value] of [
    ["unset", ""],
    ["another studio only", OTHER],
    ["malformed", `${STUDIO},`],
  ] as const) {
    it(`adopt: own-number list ${label} refuses before any claim or provider call`, async () => {
      vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", value);
      expect(await adopt()).toEqual({ ok: false, result: "refused", reason: "studio_not_allowlisted" });
      providerUntouched();
    });
    it(`provision: own-number list ${label} refuses before any claim, purchase or test send`, async () => {
      vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", value);
      expect(await provision()).toEqual({ ok: false, result: "refused", reason: "studio_not_allowlisted" });
      providerUntouched();
    });
  }
  it("a studio with the own-number permission adopts and sends exactly one test text", async () => {
    vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", STUDIO);
    expect(await adopt()).toMatchObject({ ok: true, result: "adopted" });
    expect(provider.calls.testSend).toBe(1);
  });
  it("a studio with the own-number permission provisions and sends exactly one test text", async () => {
    vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", STUDIO);
    expect(await provision()).toMatchObject({ ok: true, result: "activated" });
    expect(provider.calls.testSend).toBe(1);
  });
});
describe("the live adapter's test send honours the deployment fence", () => {
  async function liveTestSend() {
    const posts: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        posts.push(String(url));
        return { ok: true, status: 201, json: async () => ({ sid: "SM" + "1".repeat(32), from: NUMBER }) } as unknown as Response;
      }),
    );
    vi.stubEnv("TWILIO_ACCOUNT_SID", "ACtest");
    vi.stubEnv("TWILIO_AUTH_TOKEN", "sekrit");
    const { twilioProvisioningProvider } = await import("@/lib/sms/provider/twilio-provider");
    const r = await twilioProvisioningProvider(LEGACY).sendProvisioningTest({
      messagingServiceSid: MG,
      to: "+14165559999",
      body: "test",
      fromPhoneNumber: NUMBER,
    });
    return { r, posts };
  }
  for (const env of ["preview", "development"]) {
    it(`a ${env} deployment sends nothing and makes no request`, async () => {
      vi.stubEnv("VERCEL_ENV", env);
      vi.stubEnv("HONE_SMS_NON_PRODUCTION_SENDS", "");
      const { r, posts } = await liveTestSend();
      expect(r).toEqual({ ok: false, code: "provider_not_configured", retryable: false });
      expect(posts).toEqual([]);
    });
  }
  it("production sends", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    const { r, posts } = await liveTestSend();
    expect(r.ok).toBe(true);
    expect(posts).toHaveLength(1);
  });
  it("a non-production deployment an operator deliberately opened sends, exactly as appointment texts do", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("HONE_SMS_NON_PRODUCTION_SENDS", "allow");
    const { r } = await liveTestSend();
    expect(r.ok).toBe(true);
  });
});
