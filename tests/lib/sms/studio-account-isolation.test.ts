import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { madeUpTwilio } from "@/tests/lib/sms/helpers/made-up-twilio";
import { CA_STUDIO_ACCOUNT, HONE_OPEN_ENV, LEGACY, LEGACY_ENV, LEGACY_SID, LEGACY_TOKEN, PARENT_SID, US_STUDIO_ACCOUNT, US_SUB_SID, US_SUB_TOKEN } from "../../fixtures/twilio-accounts";
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => undefined }));
vi.mock("@/lib/notifications/practitioner-notifications", () => ({ recordPractitionerNotificationAndWait: async () => undefined }));
import {
  campaignStatusReaderFor,
  twilioCampaignStatusReader,
  twilioCustomerProfileProvider,
  twilioProvisioningProvider,
  twilioTollfreeInquiryStarter,
  type CampaignStatusReader,
  type CustomerProfileProvider,
  type SmsProvisioningProvider,
  type TollfreeInquiryStarter,
} from "@/lib/sms/provider";
import { pickerConnect, pickerProviderKind, pickerSearch, pickerSelect } from "@/lib/sms/sender-picker";
import { openTollFreeForm } from "@/lib/sms/toll-free-form";
import { sendSmsSafely } from "@/lib/sms/twilio";
import type { TwilioAccount } from "@/lib/sms/twilio-account";

const TOLL_FREE = "+18445550123";
const SHARED = "+16045550100";
const CLIENT = "+16045550199";
const MG = `MG${"7".repeat(32)}`;
const PN = `PN${"8".repeat(32)}`;
const BU = `BU${"9".repeat(32)}`;
type Methods = Omit<SmsProvisioningProvider, "name"> & CampaignStatusReader & TollfreeInquiryStarter & CustomerProfileProvider;

// Every request Hone can make to Twilio for a studio's own number. A new provider method does not compile until it is listed here.
const STEPS: { [K in keyof Methods]: (account: TwilioAccount) => Promise<{ ok: boolean }> } = {
  accountHoldsNumber: (a) => twilioProvisioningProvider(a).accountHoldsNumber(),
  searchAvailableNumbers: (a) => twilioProvisioningProvider(a).searchAvailableNumbers({ country: "US", limit: 5, numberType: "toll_free" }),
  isNumberAvailable: (a) => twilioProvisioningProvider(a).isNumberAvailable({ country: "US", phoneNumber: TOLL_FREE }),
  lookupResourcesByClaim: (a) => twilioProvisioningProvider(a).lookupResourcesByClaim("k"),
  lookupOwnedNumber: (a) => twilioProvisioningProvider(a).lookupOwnedNumber({ phoneNumber: TOLL_FREE, expectedMessagingServiceSid: MG }),
  readMessagingServiceConfig: (a) => twilioProvisioningProvider(a).readMessagingServiceConfig({ messagingServiceSid: MG }),
  createMessagingService: (a) => twilioProvisioningProvider(a).createMessagingService({ claimKey: "k", serviceLabel: "Maple" }),
  purchaseNumber: (a) => twilioProvisioningProvider(a).purchaseNumber({ authorize: async () => true, claimKey: "k", phoneNumber: TOLL_FREE }),
  attachNumberToService: (a) => twilioProvisioningProvider(a).attachNumberToService({ messagingServiceSid: MG, phoneNumberSid: PN, phoneNumber: TOLL_FREE }),
  configureInboundWebhook: (a) => twilioProvisioningProvider(a).configureInboundWebhook({ messagingServiceSid: MG, inboundWebhookUrl: "https://example.test/in" }),
  configureStatusCallback: (a) => twilioProvisioningProvider(a).configureStatusCallback({ messagingServiceSid: MG, statusCallbackUrl: "https://example.test/status" }),
  sendProvisioningTest: (a) => twilioProvisioningProvider(a).sendProvisioningTest({ messagingServiceSid: MG, to: CLIENT, body: "test" }),
  readCampaignStatus: (a) => twilioCampaignStatusReader(a).readCampaignStatus({ messagingServiceSid: MG }),
  readTollfreeVerification: (a) => twilioCampaignStatusReader(a).readTollfreeVerification({ phoneNumber: TOLL_FREE }),
  startTollfreeInquiry: (a) => twilioTollfreeInquiryStarter(a).startTollfreeInquiry({ phoneNumber: TOLL_FREE, notificationEmail: "n@hone.test", businessType: "business" }),
  startCustomerProfileInquiry: (a) => twilioCustomerProfileProvider(a).startCustomerProfileInquiry({ primaryProfileSid: BU, notificationEmail: "n@hone.test", resumeCustomerId: null }),
  readCustomerProfile: (a) => twilioCustomerProfileProvider(a).readCustomerProfile({ customerProfileSid: BU }),
};
const text = (account: TwilioAccount) => sendSmsSafely({ account, to: CLIENT, body: "hello", from: account.owner === "hone" ? TOLL_FREE : SHARED, messagingServiceSid: null, destinations: new Set(["CA"]) });
const steps = Object.entries({ ...STEPS, sendSmsSafely: text });

const BAD_SETTINGS: Array<[string, Record<string, string>]> = [
  ["both missing", { TWILIO_HONE_ACCOUNT_SID: "", TWILIO_HONE_AUTH_TOKEN: "" }],
  ["the token missing", { TWILIO_HONE_AUTH_TOKEN: "" }],
  ["the account missing", { TWILIO_HONE_ACCOUNT_SID: "" }],
  ["a malformed account", { TWILIO_HONE_ACCOUNT_SID: "AC123" }],
  ["a malformed token", { TWILIO_HONE_AUTH_TOKEN: "not a token" }],
  ["a space after the account", { TWILIO_HONE_ACCOUNT_SID: `${PARENT_SID} ` }],
  ["the older account", { TWILIO_HONE_ACCOUNT_SID: LEGACY_SID }],
  ["the older account and token", { TWILIO_HONE_ACCOUNT_SID: LEGACY_SID, TWILIO_HONE_AUTH_TOKEN: LEGACY_TOKEN }],
];
const setEnv = (values: Record<string, string>) => {
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
};
let twilio: ReturnType<typeof madeUpTwilio>;
beforeEach(() => {
  twilio = madeUpTwilio({ legacy: [SHARED], us: [TOLL_FREE], ca: [TOLL_FREE] });
  vi.stubGlobal("fetch", twilio.fetch);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  // Every switch is on, so only the credentials can stop a step.
  setEnv({ ...LEGACY_ENV, ...HONE_OPEN_ENV, TWILIO_FROM_NUMBER: SHARED, VERCEL_ENV: "production", HONE_SMS_PROVISIONING_FAKE: "allow" });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each(BAD_SETTINGS)("commercial account settings with %s, while the older account is complete and every switch is on", (_name, bad) => {
  beforeEach(() => setEnv(bad));
  it.each(steps)("%s asks no account", async (_step, run) => {
    expect((await run(US_STUDIO_ACCOUNT)).ok).toBe(false);
    expect(twilio.calls).toEqual([]);
  });
  it("the new side is closed, not replaced by the older account", () => {
    vi.stubEnv("HONE_SMS_PROVISIONING_FAKE", "");
    expect([campaignStatusReaderFor(US_STUDIO_ACCOUNT), pickerProviderKind(process.env)]).toEqual([null, null]);
  });
  it("an owner's search, purchase and connection stop before a claim, a consent record or a question to Twilio", async () => {
    const touched = vi.fn();
    const untouched = new Proxy({}, { get: () => touched });
    const ctx = {
      actor: { role: "owner", userId: "u", studioId: "22222222-2222-4222-8222-222222222222", studioCreatedAt: "2026-12-23T00:00:00Z", studioName: "Maple" }, env: process.env,
      provider: pickerProviderKind(process.env) ? twilioProvisioningProvider(US_STUDIO_ACCOUNT) : null, store: untouched, consents: untouched, testVerifications: untouched, confirmedCountry: "US", holdsClaim: false, rateLimit: touched,
    } as never;
    const form = { country: "US", areaCode: null, phoneNumber: TOLL_FREE, testDestination: "", testVerificationId: "", consent: { testText: true, clientsOptIn: true }, identity: { displayName: "Maple", helpContact: "help@maple.example", confirmed: true } };
    expect(await pickerSearch(ctx, { country: "US", areaCode: null })).toEqual({ ok: false, reason: "not_available" });
    expect(await pickerSelect(ctx, form)).toMatchObject({ ok: false, reason: "not_available" });
    expect(await pickerConnect(ctx, { ...form, messagingServiceSid: MG })).toMatchObject({ ok: false, reason: "not_available" });
    expect(touched).not.toHaveBeenCalled();
    expect(twilio.calls).toEqual([]);
  });
  it("a text of the older account goes out as before", async () => {
    expect(await text(LEGACY)).toMatchObject({ ok: true });
    expect(twilio.calls).toEqual(["legacy"]);
  });
});

// The older account is only read and texted from: Hone buys, changes and files nothing there.
const OLDER_ACCOUNT_STEPS = new Set(["searchAvailableNumbers", "isNumberAvailable", "lookupResourcesByClaim", "lookupOwnedNumber", "readMessagingServiceConfig", "sendProvisioningTest", "readCampaignStatus", "readTollfreeVerification", "readCustomerProfile", "sendSmsSafely"]);
describe("with every setting complete", () => {
  it.each(steps)("%s asks only the studio's own subaccount, never another studio's, the parent or the older account", async (_step, run) => {
    for (const [account, name] of [[US_STUDIO_ACCOUNT, "us"], [CA_STUDIO_ACCOUNT, "ca"]] as const) {
      twilio.calls.length = 0;
      await run(account);
      expect(new Set(twilio.calls)).toEqual(new Set([name]));
    }
    expect(twilio.refused.filter((r) => r === "credentials")).toEqual([]);
  });
  it.each(steps)("%s for the older account: read or text only", async (step, run) => {
    const out = await run(LEGACY);
    expect(new Set(twilio.calls)).toEqual(new Set(OLDER_ACCOUNT_STEPS.has(step) ? ["legacy"] : []));
    if (!OLDER_ACCOUNT_STEPS.has(step)) expect(out).toMatchObject({ ok: false, code: "provider_not_configured" });
  });
  it("a subaccount Hone does not know is given no key, so nothing is asked", async () => {
    for (const [, run] of steps) expect((await run({ owner: "hone", accountSid: `AC${"9".repeat(32)}` })).ok).toBe(false);
    expect(twilio.calls).toEqual([]);
  });
});

describe("Twilio refused a US number and the owner corrects it", () => {
  const LAST_DAY = new Date(Date.now() + 3 * 86_400_000).toISOString();
  const HH = `HH${"c".repeat(32)}`;
  function world() {
    const asked: Array<{ account: string; what: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const user = Buffer.from(new Headers(init.headers).get("authorization")!.replace("Basic ", ""), "base64").toString();
      asked.push({ account: user === `${US_SUB_SID}:${US_SUB_TOKEN}` ? "us" : "other", what: `${init.method} ${new URL(url).pathname.replace(/AC[0-9a-f]{32}/, "{account}")}` });
      if (url.includes("/IncomingPhoneNumbers.json")) return Response.json({ incoming_phone_numbers: [{ sid: PN, phone_number: TOLL_FREE }] });
      if (url.includes("/Tollfree/Verifications")) return Response.json({ verifications: [{ sid: HH, status: "TWILIO_REJECTED", edit_allowed: true, edit_expiration: LAST_DAY, error_code: 30498, rejection_reasons: [] }] });
      return Response.json({ inquiry_id: "inq_1", inquiry_session_token: "session-1", registration_id: HH }, { status: 201 });
    }));
    const recorded = { sender_id: "sender", phone_number: TOLL_FREE, kind: "toll_free_verification", status: "pending", missing_information: null as string | null, provider_reference: HH, updated_at: "v1" };
    const admin = {
      rpc: async (fn: string, args: Record<string, unknown>) => {
        if (fn === "us_texting_entitlement") return Promise.resolve({ data: "legacy", error: null });
        if (fn === "get_live_studio_sms_sender_registration_state") return { error: null, data: { senders: [{ id: "sender", status: "awaiting_verification", phone_number: TOLL_FREE, messaging_service_sid: MG }], campaign_bindings: [], registrations: [{ ...recorded }] } };
        if (fn === "record_studio_sms_sender_registration") {
          Object.assign(recorded, { status: args.p_status, missing_information: args.p_missing, updated_at: "v2" });
          return { error: null, data: [{ result: "recorded" }] };
        }
        if (fn === "studio_own_number_plan") return { data: "runs", error: null };
        return { data: null, error: { code: "XX000" } };
      },
    } as unknown as SupabaseClient;
    const open = () => openTollFreeForm({
      admin, actor: { role: "owner", studioId: "22222222-2222-4222-8222-222222222222" }, sender: { status: "awaiting_verification", phone_number: TOLL_FREE },
      starter: twilioTollfreeInquiryStarter(US_STUDIO_ACCOUNT), reader: { provider: twilioCampaignStatusReader(US_STUDIO_ACCOUNT), account: US_STUDIO_ACCOUNT }, env: { TWILIO_HONE_NOTIFICATION_EMAIL: "n@hone.test" },
      businessType: "", approvedCustomerProfileSid: async () => null, rateLimit: async () => ({ allowed: true }),
    });
    return { asked, open };
  }
  it("the answer is read and the form opened in the studio's own subaccount, for the same number, and nothing is bought", async () => {
    const { asked, open } = world();
    expect(await open()).toMatchObject({ ok: true });
    expect(asked).toEqual([
      { account: "us", what: "GET /2010-04-01/Accounts/{account}/IncomingPhoneNumbers.json" },
      { account: "us", what: "GET /v1/Tollfree/Verifications" },
      { account: "us", what: "POST /v1/ComplianceInquiries/Tollfree/Initialize" },
    ]);
  });
  it("with settings that no longer work, the form stays closed and the older account is not asked", async () => {
    const { asked, open } = world();
    setEnv({ TWILIO_HONE_ACCOUNT_SID: LEGACY_SID });
    expect(await open()).toMatchObject({ ok: false, reason: "unavailable" });
    expect(asked).toEqual([]);
  });
});
