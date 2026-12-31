import { beforeEach, describe, expect, it, vi } from "vitest";
import { PICKER_IDLE } from "@/lib/sms/sender-picker-copy";
import { HONE_OPEN_ENV, US_STUDIO_ACCOUNT } from "../../fixtures/twilio-accounts";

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
  return { reached, recorder, country: vi.fn(), recovery: vi.fn(), sender: vi.fn(), setup: vi.fn(), told: vi.fn() };
});
// Exercise the original allowlist and purchase flow only after an explicit legacy answer.
vi.mock("@/lib/sms/us-texting-entitlement", () => ({ readUsTextingEntitlement: async () => "legacy" }));
vi.mock("@/lib/sms/text-choice", () => ({ saveTextChoice: async () => "not_open" }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: m.country }));
vi.mock("@/lib/rate-limit/public", () => ({ limitTokenRoute: async () => ({ allowed: true }) }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ practitioner: { role: "owner", user_id: "owner" }, studio: { id: "studio", name: "Maple Studio" } }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/sms/sender-status", async (load) => ({ ...(await load<object>()), readOwnStudioSmsSender: m.sender }));
vi.mock("@/lib/sms/studio-twilio", () => ({ accountForSetup: m.setup, studioTwilioAccount: async () => null, studioStatusReader: async () => null }));
vi.mock("@/lib/sms/campaign-binding-sync", async (load) => ({ ...(await load<object>()), tellHone: m.told }));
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
  m.told.mockReset();
  m.sender.mockResolvedValue({ ok: true, sender: { id: "sender", status: "error", phone_number: null } });
  m.setup.mockReset().mockResolvedValue({ ok: true, account: US_STUDIO_ACCOUNT });
  for (const [name, value] of Object.entries(HONE_OPEN_ENV)) vi.stubEnv(name, value);
  vi.stubEnv("TWILIO_ACCOUNT_SID", "AC-test");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "token-test");
  vi.stubEnv("TWILIO_WEBHOOK_BASE_URL", "https://twin.example.test");
  vi.stubEnv("SMS_PHONE_HASH_KEYS", JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") }));
  vi.stubEnv("SMS_PHONE_HASH_ACTIVE_KEY", "k1");
});

const LOCAL = "+16045550102";
const TOLL_FREE = "+18445550123";
const EVERY_ACTION: [string, () => Promise<{ ok: boolean; message: string | null }>][] = [
  ["search", () => search("")],
  ["search claiming the United States", () => search("US")],
  ["select a local number", () => actions.selectSenderNumberAction(PICKER_IDLE, setup(LOCAL, ""))],
  ["select a toll-free number", () => actions.selectSenderNumberAction(PICKER_IDLE, setup(TOLL_FREE, "US"))],
  ["connect", () => actions.connectSenderNumberAction(PICKER_IDLE, setup(LOCAL, ""))],
  ["retry a saved setup", () => actions.retrySavedSenderNumberAction(PICKER_IDLE, setup(LOCAL, ""))],
  ["send a mobile code", () => actions.sendTestNumberCodeAction("+16045550101")],
  ["check a mobile code", () => actions.checkTestNumberCodeAction({ verificationId: "v1", phone: "+16045550101", code: "123456" })],
];

describe("a US studio sets up its own toll-free number, and never a local one", () => {
  beforeEach(() => {
    m.country.mockResolvedValue({ ok: true, jurisdiction: { country: "US", currency: "usd" } });
    m.setup.mockResolvedValue({ ok: true, account: US_STUDIO_ACCOUNT });
  });
  it("the list of numbers is read on the studio's own account, and without a choice nothing is asked", async () => {
    await search("US");
    expect(m.setup).toHaveBeenCalledExactlyOnceWith({ admin: {}, studioId: "studio", kind: "live", holdsNumber: false });
    expect(m.reached).toEqual(["provider.searchAvailableNumbers"]);
    expect(await actions.selectSenderNumberAction(PICKER_IDLE, setup("", "US"))).toMatchObject({ ok: false });
    expect(m.reached).toEqual(["provider.searchAvailableNumbers"]);
  });
  it("a local number is refused before the agreement, the claim or Twilio", async () => {
    for (const run of [actions.selectSenderNumberAction, actions.connectSenderNumberAction]) {
      expect(await run(PICKER_IDLE, setup(LOCAL, "US"))).toMatchObject({ ok: false });
    }
    expect(m.reached).toEqual([]);
  });
  it("stops a stale selection or retry if the displayed setup choices have since closed", async () => {
    for (const run of [actions.selectSenderNumberAction, actions.retrySavedSenderNumberAction]) {
      const stale = setup(TOLL_FREE, "US");
      stale.set("textKindsShown", "yes");
      stale.set("send_confirmation_sms", "yes");
      expect(await run(PICKER_IDLE, stale)).toMatchObject({ ok: false, message: expect.stringContaining("Reload") });
    }
    expect(m.reached).toEqual([]);
  });
  it("a number that is held already is announced, so its stored account is used", async () => {
    m.sender.mockResolvedValue({ ok: true, sender: { id: "sender", status: "error", phone_number: TOLL_FREE } });
    await actions.selectSenderNumberAction(PICKER_IDLE, setup(TOLL_FREE, "US"));
    expect(m.setup).toHaveBeenCalledWith(expect.objectContaining({ holdsNumber: true }));
  });
  it("a number that was given back is not held, so the studio starts on an account of its own", async () => {
    m.sender.mockResolvedValue({ ok: true, sender: { id: "sender", status: "released", phone_number: TOLL_FREE } });
    await actions.selectSenderNumberAction(PICKER_IDLE, setup("", "US"));
    expect(m.setup).toHaveBeenCalledWith(expect.objectContaining({ holdsNumber: false }));
  });
  it("a sender that cannot be read counts as a held number, so no new account can come of it", async () => {
    m.sender.mockResolvedValue({ ok: false });
    await actions.selectSenderNumberAction(PICKER_IDLE, setup("", "US"));
    expect(m.setup).toHaveBeenCalledWith(expect.objectContaining({ holdsNumber: true }));
  });
  it.each(EVERY_ACTION)("%s with a stopped account: refused, nothing is touched, and Hone really is told", async (_name, run) => {
    m.setup.mockResolvedValue({ ok: false, reason: "stopped" });
    expect(await run()).toMatchObject({ ok: false, message: expect.stringContaining("Hone has been told") });
    expect(m.told).toHaveBeenCalledExactlyOnceWith("studio", { why: "account_stopped", codes: [] });
    expect(m.reached).toEqual([]);
  });
  it.each(["busy", "unavailable", "country_not_confirmed"])("an account that is %s is a wait, not a call to Hone", async (reason) => {
    m.setup.mockResolvedValue({ ok: false, reason });
    expect(await search("US")).toMatchObject({ ok: false });
    expect(m.told).not.toHaveBeenCalled();
    expect(m.reached).toEqual([]);
  });
});

describe("a Canadian studio has no number of its own to set up: it asks for Hone's shared one", () => {
  it.each(EVERY_ACTION)("%s: refused in plain words, and no account, claim, code or text comes of it", async (_name, run) => {
    m.country.mockResolvedValue({ ok: true, jurisdiction: { country: "CA", currency: "cad" } });
    expect(await run()).toMatchObject({ ok: false, message: "Your studio can't get a number of its own yet. Nothing was set up. Your emails still go out." });
    expect(m.setup).not.toHaveBeenCalled();
    expect(m.reached).toEqual([]);
  });
});

describe("a studio whose country is not confirmed or not served", () => {
  it("a country Hone does not serve makes no account", async () => {
    m.country.mockResolvedValue({ ok: true, jurisdiction: { country: "MX", currency: "mxn" } });
    expect(await search("")).toMatchObject({ ok: false, message: expect.stringContaining("can't get a number of its own yet") });
    expect(m.setup).not.toHaveBeenCalled();
  });
  it.each(EVERY_ACTION)("%s: refused before anything is touched", async (_name, run) => {
    m.country.mockResolvedValue({ ok: false, reason: "read_failed" });
    expect(await run()).toMatchObject({ ok: false, message: expect.stringContaining("Confirm your studio's country first.") });
    expect(m.reached).toEqual([]);
    expect(m.setup).not.toHaveBeenCalled();
  });
});

describe("a US studio can", () => {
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
