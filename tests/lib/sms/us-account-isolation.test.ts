import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { twoAccountTwilio } from "@/tests/lib/sms/helpers/two-account-twilio";
import { CA_ACCOUNT_ENV, CA_ACCOUNT_SID, CA_AUTH_TOKEN, US_ACCOUNT_SID, US_AUTH_TOKEN, US_OPEN_ENV } from "../../fixtures/us-twilio-account";
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => undefined }));
vi.mock("@/lib/notifications/practitioner-notifications", () => ({ recordPractitionerNotificationAndWait: async () => undefined }));
import {
  campaignStatusReaderFor,
  liveProvisioningArmed,
  resolveProvisioningProvider,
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
  searchAvailableNumbers: (a) => twilioProvisioningProvider(a).searchAvailableNumbers({ country: "US", limit: 5, numberType: "toll_free" }),
  isNumberAvailable: (a) => twilioProvisioningProvider(a).isNumberAvailable({ country: "US", phoneNumber: TOLL_FREE }),
  lookupResourcesByClaim: (a) => twilioProvisioningProvider(a).lookupResourcesByClaim("k"),
  lookupOwnedNumber: (a) => twilioProvisioningProvider(a).lookupOwnedNumber({ phoneNumber: TOLL_FREE, expectedMessagingServiceSid: MG }),
  readMessagingServiceConfig: (a) => twilioProvisioningProvider(a).readMessagingServiceConfig({ messagingServiceSid: MG }),
  createMessagingService: (a) => twilioProvisioningProvider(a).createMessagingService({ claimKey: "k", serviceLabel: "Maple" }),
  purchaseNumber: (a) => twilioProvisioningProvider(a).purchaseNumber({ claimKey: "k", phoneNumber: TOLL_FREE }),
  attachNumberToService: (a) => twilioProvisioningProvider(a).attachNumberToService({ messagingServiceSid: MG, phoneNumberSid: PN }),
  configureInboundWebhook: (a) => twilioProvisioningProvider(a).configureInboundWebhook({ messagingServiceSid: MG, inboundWebhookUrl: "https://example.test/in" }),
  configureStatusCallback: (a) => twilioProvisioningProvider(a).configureStatusCallback({ messagingServiceSid: MG, statusCallbackUrl: "https://example.test/status" }),
  sendProvisioningTest: (a) => twilioProvisioningProvider(a).sendProvisioningTest({ messagingServiceSid: MG, to: CLIENT, body: "test" }),
  readCampaignStatus: (a) => twilioCampaignStatusReader(a).readCampaignStatus({ messagingServiceSid: MG }),
  readTollfreeVerification: (a) => twilioCampaignStatusReader(a).readTollfreeVerification({ phoneNumber: TOLL_FREE }),
  startTollfreeInquiry: (a) => twilioTollfreeInquiryStarter(a).startTollfreeInquiry({ phoneNumber: TOLL_FREE, notificationEmail: "n@hone.test", businessType: "business" }),
  startCustomerProfileInquiry: (a) => twilioCustomerProfileProvider(a).startCustomerProfileInquiry({ primaryProfileSid: BU, notificationEmail: "n@hone.test", resumeCustomerId: null }),
  readCustomerProfile: (a) => twilioCustomerProfileProvider(a).readCustomerProfile({ customerProfileSid: BU }),
};
const text = (account: TwilioAccount) => sendSmsSafely({ account, to: CLIENT, body: "hello", from: account === "us" ? TOLL_FREE : SHARED, messagingServiceSid: null, destinations: new Set(["CA"]) });
const steps = Object.entries({ ...STEPS, sendSmsSafely: text });

const BAD_US: Array<[string, Record<string, string>]> = [
  ["both missing", { TWILIO_US_ACCOUNT_SID: "", TWILIO_US_AUTH_TOKEN: "" }],
  ["the token missing", { TWILIO_US_AUTH_TOKEN: "" }],
  ["the account missing", { TWILIO_US_ACCOUNT_SID: "" }],
  ["a malformed account", { TWILIO_US_ACCOUNT_SID: "AC123" }],
  ["a malformed token", { TWILIO_US_AUTH_TOKEN: "not a token" }],
  ["a space after the account", { TWILIO_US_ACCOUNT_SID: `${US_ACCOUNT_SID} ` }],
  ["the Canadian account", { TWILIO_US_ACCOUNT_SID: CA_ACCOUNT_SID }],
  ["the Canadian account and token", { TWILIO_US_ACCOUNT_SID: CA_ACCOUNT_SID, TWILIO_US_AUTH_TOKEN: CA_AUTH_TOKEN }],
];
const setEnv = (values: Record<string, string>) => {
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
};
let twilio: ReturnType<typeof twoAccountTwilio>;
beforeEach(() => {
  twilio = twoAccountTwilio({ ca: [SHARED], us: [TOLL_FREE] });
  vi.stubGlobal("fetch", twilio.fetch);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  // Every switch is on, both accounts', so only the credentials can stop a step.
  setEnv({ ...CA_ACCOUNT_ENV, ...US_OPEN_ENV, HONE_SMS_CANADIAN_OWN_NUMBERS: "true", TWILIO_FROM_NUMBER: SHARED, VERCEL_ENV: "production", HONE_SMS_PROVISIONING_FAKE: "allow" });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each(BAD_US)("US settings with %s, while the Canadian account is complete and every switch is on", (_name, bad) => {
  beforeEach(() => setEnv(bad));
  it.each(steps)("%s asks neither account", async (_step, run) => {
    expect((await run("us")).ok).toBe(false);
    expect(twilio.calls).toEqual([]);
  });
  it("the US side is closed, not replaced by the Canadian one or the fake", () => {
    expect([liveProvisioningArmed("us"), campaignStatusReaderFor("us"), pickerProviderKind(process.env, "us")]).toEqual([false, null, null]);
    expect(resolveProvisioningProvider("us").name).toBe("fake");
  });
  it("a US owner's search, purchase and connection stop before a claim, a consent record or a question to Twilio", async () => {
    const touched = vi.fn();
    const untouched = new Proxy({}, { get: () => touched });
    const ctx = {
      actor: { role: "owner", userId: "u", studioId: "22222222-2222-4222-8222-222222222222", studioCreatedAt: "2026-12-23T00:00:00Z", studioName: "Maple" }, env: process.env,
      provider: pickerProviderKind(process.env, "us") ? twilioProvisioningProvider("us") : null, store: untouched, consents: untouched, testVerifications: untouched, confirmedCountry: "US", holdsClaim: false, rateLimit: touched,
    } as never;
    const form = { country: "US", areaCode: null, phoneNumber: TOLL_FREE, testDestination: "", testVerificationId: "", consent: { testText: true, clientsOptIn: true }, identity: { displayName: "Maple", helpContact: "help@maple.example", confirmed: true } };
    expect(await pickerSearch(ctx, { country: "US", areaCode: null })).toEqual({ ok: false, reason: "not_available" });
    expect(await pickerSelect(ctx, form)).toMatchObject({ ok: false, reason: "not_available" });
    expect(await pickerConnect(ctx, { ...form, messagingServiceSid: MG })).toMatchObject({ ok: false, reason: "not_available" });
    expect(touched).not.toHaveBeenCalled();
    expect(twilio.calls).toEqual([]);
  });
  it("a Canadian text goes out as before", async () => {
    expect(await text("ca")).toMatchObject({ ok: true });
    expect(twilio.calls).toEqual(["ca"]);
  });
});

describe("with both accounts complete", () => {
  it.each(steps)("%s asks only the account it is given", async (_step, run) => {
    for (const account of ["us", "ca"] as const) {
      twilio.calls.length = 0;
      await run(account);
      expect(new Set(twilio.calls)).toEqual(new Set([account]));
    }
    expect(twilio.refused.filter((r) => r === "credentials")).toEqual([]);
  });
});

describe("Twilio refused a US number and the owner corrects it", () => {
  const LAST_DAY = new Date(Date.now() + 3 * 86_400_000).toISOString();
  const HH = `HH${"c".repeat(32)}`;
  function world() {
    const asked: Array<{ account: string; what: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const user = Buffer.from(new Headers(init.headers).get("authorization")!.replace("Basic ", ""), "base64").toString();
      asked.push({ account: user === `${US_ACCOUNT_SID}:${US_AUTH_TOKEN}` ? "us" : "other", what: `${init.method} ${new URL(url).pathname.replace(/AC[0-9a-f]{32}/, "{account}")}` });
      if (url.includes("/IncomingPhoneNumbers.json")) return Response.json({ incoming_phone_numbers: [{ sid: PN, phone_number: TOLL_FREE }] });
      if (url.includes("/Tollfree/Verifications")) return Response.json({ verifications: [{ sid: HH, status: "TWILIO_REJECTED", edit_allowed: true, edit_expiration: LAST_DAY, error_code: 30498, rejection_reasons: [] }] });
      return Response.json({ inquiry_id: "inq_1", inquiry_session_token: "session-1", registration_id: HH }, { status: 201 });
    }));
    const recorded = { sender_id: "sender", phone_number: TOLL_FREE, kind: "toll_free_verification", status: "pending", missing_information: null as string | null, provider_reference: HH, updated_at: "v1" };
    const admin = {
      rpc: async (fn: string, args: Record<string, unknown>) => {
        if (fn === "get_live_studio_sms_sender_registration_state") return { error: null, data: { senders: [{ id: "sender", status: "awaiting_verification", phone_number: TOLL_FREE, messaging_service_sid: MG }], campaign_bindings: [], registrations: [{ ...recorded }] } };
        if (fn === "record_studio_sms_sender_registration") {
          Object.assign(recorded, { status: args.p_status, missing_information: args.p_missing, updated_at: "v2" });
          return { error: null, data: [{ result: "recorded" }] };
        }
        return { data: null, error: { code: "XX000" } };
      },
    } as unknown as SupabaseClient;
    const open = () => openTollFreeForm({
      admin, actor: { role: "owner", studioId: "22222222-2222-4222-8222-222222222222" }, sender: { status: "awaiting_verification", phone_number: TOLL_FREE },
      starter: twilioTollfreeInquiryStarter("us"), reader: twilioCampaignStatusReader("us"), env: { TWILIO_US_TOLLFREE_NOTIFICATION_EMAIL: "n@hone.test" },
      businessType: "", approvedCustomerProfileSid: async () => null, rateLimit: async () => ({ allowed: true }),
    });
    return { asked, open };
  }
  it("the answer is read and the form opened on the US account, for the same number, and nothing is bought", async () => {
    const { asked, open } = world();
    expect(await open()).toMatchObject({ ok: true });
    expect(asked).toEqual([
      { account: "us", what: "GET /2010-04-01/Accounts/{account}/IncomingPhoneNumbers.json" },
      { account: "us", what: "GET /v1/Tollfree/Verifications" },
      { account: "us", what: "POST /v1/ComplianceInquiries/Tollfree/Initialize" },
    ]);
  });
  it("with US settings that no longer work, the form stays closed and the Canadian account is not asked", async () => {
    const { asked, open } = world();
    setEnv({ TWILIO_US_ACCOUNT_SID: CA_ACCOUNT_SID });
    expect(await open()).toMatchObject({ ok: false, reason: "unavailable" });
    expect(asked).toEqual([]);
  });
});
