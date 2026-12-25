import { beforeEach, describe, expect, it, vi } from "vitest";
import { PICKER_IDLE } from "@/lib/sms/sender-picker-copy";
import { US_OPEN_ENV } from "../../fixtures/us-twilio-account";

const m = vi.hoisted(() => {
  const reached: string[] = [];
  const answers: Record<string, unknown> = {
    "consents.record": { ok: true },
    "provider.isNumberAvailable": { ok: true, available: true },
    "provider.searchAvailableNumbers": { ok: true, candidates: [] },
    "store.claim": { result: "not_owner" },
  };
  const recorder = (name: string) =>
    new Proxy({}, { get: (_t, key) => async () => {
      reached.push(`${name}.${String(key)}`);
      return answers[`${name}.${String(key)}`] ?? { ok: false, result: "error", reason: "provider_unavailable" };
    } });
  return { reached, recorder, country: vi.fn(), recovery: vi.fn() };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: m.country }));
vi.mock("@/lib/rate-limit/public", () => ({ limitTokenRoute: async () => ({ allowed: true }) }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ practitioner: { role: "owner", user_id: "owner" }, studio: { id: "studio", name: "Maple Studio" } }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/sms/sender-status", async (load) => ({ ...(await load<object>()), readOwnStudioSmsSender: async () => ({ ok: true, sender: { id: "sender", status: "error" } }) }));
vi.mock("@/lib/sms/sender-setup-recovery", () => ({ readOwnSenderRecovery: m.recovery }));
vi.mock("@/lib/sms/provider", () => ({ twilioProvisioningProvider: () => m.recorder("provider"), campaignStatusReaderFor: () => m.recorder("provider") }));
vi.mock("@/lib/sms/provisioning-store", () => ({ createProvisioningStore: () => m.recorder("store") }));
vi.mock("@/lib/sms/owner-consent", () => ({ createOwnerConsentRecorder: () => m.recorder("consents") }));
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({ lookupPhoneWideSuppression: async () => ({ ok: true, suppressed: false }) }));
vi.mock("@/lib/sms/studio-pause", async (load) => ({ ...(await load<object>()), studioSmsPaused: async () => false }));
vi.mock("@/lib/sms/test-phone-verification", async (load) => ({
  ...(await load<object>()),
  createTestVerificationStore: () => m.recorder("codes"),
  pickerVerificationProvider: () => m.recorder("verify"),
}));

const actions = await import("@/app/(app)/settings/integrations/text-messaging/actions");
const SERVICE = `MG${"a".repeat(32)}`;
const setup = (phoneNumber: string, country: string) => {
  const form = new FormData();
  for (const [key, value] of Object.entries({
    phoneNumber, country, messagingServiceSid: SERVICE, testDestination: "+16045550101", testVerificationId: "v1",
    smsDisplayName: "Maple Studio", helpContact: "help@maple.example", consentTestText: "yes", consentClientsOptIn: "yes",
  })) form.set(key, value);
  return form;
};
const search = (country: string) => {
  const form = new FormData();
  form.set("country", country);
  return actions.searchSenderNumbersAction(PICKER_IDLE, form);
};

beforeEach(() => {
  m.reached.length = 0;
  m.recovery.mockReset();
  for (const [name, value] of Object.entries(US_OPEN_ENV)) vi.stubEnv(name, value);
  vi.stubEnv("TWILIO_ACCOUNT_SID", "AC-test");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "token-test");
  vi.stubEnv("TWILIO_WEBHOOK_BASE_URL", "https://twin.example.test");
  vi.stubEnv("SMS_PHONE_HASH_KEYS", JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") }));
  vi.stubEnv("SMS_PHONE_HASH_ACTIVE_KEY", "k1");
});

const LOCAL = "+16045550102";
const TOLL_FREE = "+18445550123";
const EVERY_ACTION: [string, () => Promise<{ ok: boolean; message: string | null }>][] = [
  ["search", () => search("CA")],
  ["search claiming the United States", () => search("US")],
  ["select a local number", () => actions.selectSenderNumberAction(PICKER_IDLE, setup(LOCAL, "CA"))],
  ["select a toll-free number", () => actions.selectSenderNumberAction(PICKER_IDLE, setup(TOLL_FREE, "US"))],
  ["connect", () => actions.connectSenderNumberAction(PICKER_IDLE, setup(LOCAL, "CA"))],
  ["retry a saved setup", () => actions.retrySavedSenderNumberAction(PICKER_IDLE, setup(LOCAL, "CA"))],
  ["send a mobile code", () => actions.sendTestNumberCodeAction("+16045550101")],
  ["check a mobile code", () => actions.checkTestNumberCodeAction({ verificationId: "v1", phone: "+16045550101", code: "123456" })],
];

describe("a Canadian studio cannot set up its own number", () => {
  beforeEach(() => {
    m.country.mockResolvedValue({ ok: true, jurisdiction: { country: "CA", currency: "cad" } });
    m.recovery.mockResolvedValue({ attempt: { method: "saved", country: "CA", phoneNumber: LOCAL, areaCode: null }, messagingServiceSid: SERVICE });
  });
  it.each(EVERY_ACTION)("%s: refused with the way forward, and no provider, claim, consent or code is touched", async (_name, run) => {
    const out = await run();
    expect(out).toMatchObject({ ok: false, message: expect.stringContaining("Ask for Hone's shared number instead.") });
    expect(m.reached).toEqual([]);
    expect(m.recovery).not.toHaveBeenCalled();
  });
});

describe("a studio whose country is not confirmed", () => {
  it.each(EVERY_ACTION)("%s: refused before anything is touched", async (_name, run) => {
    m.country.mockResolvedValue({ ok: false, reason: "read_failed" });
    expect(await run()).toMatchObject({ ok: false, message: expect.stringContaining("Confirm your studio's country first.") });
    expect(m.reached).toEqual([]);
  });
});

describe("a US studio still can", () => {
  beforeEach(() => {
    m.country.mockResolvedValue({ ok: true, jurisdiction: { country: "US", currency: "usd" } });
  });
  it("search reaches the provider", async () => {
    await search("US");
    expect(m.reached).toEqual(["provider.searchAvailableNumbers"]);
  });
  it("select records the agreement, then claims the number", async () => {
    await actions.selectSenderNumberAction(PICKER_IDLE, setup(TOLL_FREE, "US"));
    expect(m.reached.filter((call) => !call.startsWith("provider."))).toEqual(["consents.record", "store.claim"]);
  });
  it("connect and a saved retry reach the claim", async () => {
    m.recovery.mockResolvedValue({ attempt: { method: "saved", country: "US", phoneNumber: TOLL_FREE, areaCode: null }, messagingServiceSid: SERVICE });
    for (const run of [actions.connectSenderNumberAction, actions.retrySavedSenderNumberAction]) {
      m.reached.length = 0;
      await run(PICKER_IDLE, setup(TOLL_FREE, "US"));
      expect(m.reached).toContain("consents.record");
    }
  });
});
