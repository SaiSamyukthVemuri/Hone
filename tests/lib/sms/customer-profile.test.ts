import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
import { HONE_OPEN_ENV, US_STUDIO_ACCOUNT } from "../../fixtures/twilio-accounts";
import type { CustomerProfileStatus } from "@/lib/sms/provider/types";
import {
  approvedProfileSid,
  customerProfileMessage,
  refreshCustomerProfile,
  startCustomerProfile,
  type CustomerProfileStore,
  type StudioCustomerProfile,
} from "@/lib/sms/customer-profile";
import { startTollFreeVerification } from "@/lib/sms/toll-free-verification";

const STUDIO = "11111111-1111-4111-8111-111111111111";
const OWNER = { role: "owner", studioId: STUDIO };
const PRIMARY = `BU${"a".repeat(32)}`;
const ENV = { TWILIO_HONE_PRIMARY_PROFILE_SID: PRIMARY, TWILIO_HONE_NOTIFICATION_EMAIL: "texting-verifications@hone.test" };
const SID = `BU${"b".repeat(32)}`;
const CUSTOMER = `tri1.us1.trusthub.AC${"0".repeat(32)}.customer.${SID}`;
const WAITING = { status: "awaiting_verification", phone_number: "+18445550123" };

const paid = async () => "ok" as const;
function memoryStore(initial: StudioCustomerProfile | null = null, recordResult?: string) {
  let held = initial;
  const writes: Array<[string, string, CustomerProfileStatus]> = [];
  const store: CustomerProfileStore = {
    read: async () => held,
    record: async (studioId, customerId, status) => {
      writes.push([studioId, customerId, status]);
      if (recordResult) return recordResult;
      held = { updatedAt: "snapshot", customerProfileSid: customerId.slice(-34), customerId, status };
      return "recorded";
    },
  };
  return { store, writes, held: () => held };
}

describe("a registered business's own profile, verified inside Hone", () => {
  it("opens a new profile under Hone's primary profile and records it as a draft before returning the session", async () => {
    const provider = new FakeSmsProvisioningProvider();
    const m = memoryStore();
    const out = await startCustomerProfile({ plan: paid, actor: OWNER, sender: WAITING, store: m.store, provider, env: ENV });
    expect(out).toEqual({ ok: true, sessionId: expect.stringMatching(/^inq_/), sessionToken: expect.any(String) });
    expect(provider.profileInquiries).toEqual([{ primaryProfileSid: PRIMARY, notificationEmail: ENV.TWILIO_HONE_NOTIFICATION_EMAIL, resumeCustomerId: null }]);
    expect(m.writes).toHaveLength(1);
    expect(m.writes[0]![2]).toBe("draft");
  });
  it.each(["draft", "rejected"] as const)("a %s profile is resumed by its own customer id, and nothing new is recorded", async (status) => {
    const provider = new FakeSmsProvisioningProvider();
    const m = memoryStore({ updatedAt: "snapshot", customerProfileSid: SID, customerId: CUSTOMER, status });
    expect((await startCustomerProfile({ plan: paid, actor: OWNER, sender: WAITING, store: m.store, provider, env: ENV })).ok).toBe(true);
    expect(provider.profileInquiries[0]!.resumeCustomerId).toBe(CUSTOMER);
    expect(m.writes).toEqual([]);
  });
  it.each([
    ["approved", "already_approved"],
    ["pending_review", "in_review"],
    ["in_review", "in_review"],
  ] as const)("a %s profile cannot be reopened", async (status, reason) => {
    const provider = new FakeSmsProvisioningProvider();
    const m = memoryStore({ updatedAt: "snapshot", customerProfileSid: SID, customerId: CUSTOMER, status });
    expect(await startCustomerProfile({ plan: paid, actor: OWNER, sender: WAITING, store: m.store, provider, env: ENV })).toEqual({ ok: false, reason });
    expect(provider.calls.customerProfileInquiry).toBe(0);
  });
  it.each([
    ["a non-owner", { ...OWNER, role: "practitioner" }, ENV, "not_owner"],
    ["no primary profile", OWNER, { TWILIO_HONE_NOTIFICATION_EMAIL: ENV.TWILIO_HONE_NOTIFICATION_EMAIL }, "not_configured"],
    ["a malformed primary profile", OWNER, { ...ENV, TWILIO_HONE_PRIMARY_PROFILE_SID: "BU123" }, "not_configured"],
    ["no notification address", OWNER, { TWILIO_HONE_PRIMARY_PROFILE_SID: PRIMARY }, "not_configured"],
  ] as const)("refuses %s without calling the provider", async (_l, actor, env, reason) => {
    const provider = new FakeSmsProvisioningProvider();
    expect(await startCustomerProfile({ plan: paid, actor, sender: WAITING, store: memoryStore().store, provider, env })).toEqual({ ok: false, reason });
    expect(provider.calls.customerProfileInquiry).toBe(0);
  });
  it.each([
    ["no number", null],
    ["a local number", { status: "active", phone_number: "+14165550123" }],
    ["a number still being set up", { status: "provisioning", phone_number: "+18445550123" }],
  ] as const)("refuses a studio with %s, without calling the provider or writing", async (_l, sender) => {
    const provider = new FakeSmsProvisioningProvider();
    const m = memoryStore();
    expect(await startCustomerProfile({ plan: paid, actor: OWNER, sender, store: m.store, provider, env: ENV })).toEqual({ ok: false, reason: "no_waiting_number" });
    expect(provider.calls.customerProfileInquiry).toBe(0);
    expect(m.writes).toEqual([]);
  });
  it("refuses when provisioning is off, and when the provider fails", async () => {
    expect(await startCustomerProfile({ plan: paid, actor: OWNER, sender: WAITING, store: memoryStore().store, provider: null, env: ENV })).toEqual({ ok: false, reason: "provisioning_off" });
    const failing = new FakeSmsProvisioningProvider({ customerProfileFails: "provider_unavailable" });
    expect(await startCustomerProfile({ plan: paid, actor: OWNER, sender: WAITING, store: memoryStore().store, provider: failing, env: ENV })).toEqual({ ok: false, reason: "unavailable" });
  });
  it("a profile Hone could not record never reaches the owner, so no form is filled that Hone cannot find again", async () => {
    const m = memoryStore(null, "profile_taken");
    expect(await startCustomerProfile({ plan: paid, actor: OWNER, sender: WAITING, store: m.store, provider: new FakeSmsProvisioningProvider(), env: ENV })).toEqual({ ok: false, reason: "record_failed" });
  });
  it.each([[null, "first"], ["draft", "correction"], ["rejected", "correction"]] as const)("the plan is asked before a %s profile opens, as a %s request", async (status, step) => {
    for (const [plan, reason] of [["no_plan", "no_paid_plan"], ["unreadable", "plan_unreadable"]] as const) {
      const provider = new FakeSmsProvisioningProvider();
      const m = memoryStore(status && { updatedAt: "snapshot", customerProfileSid: SID, customerId: CUSTOMER, status });
      const asked: string[] = [];
      expect(await startCustomerProfile({ actor: OWNER, sender: WAITING, store: m.store, provider, env: ENV, plan: async (s) => (asked.push(s), plan) })).toEqual({ ok: false, reason });
      expect([asked, provider.calls.customerProfileInquiry, m.writes]).toEqual([[step], 0, []]);
    }
  });
  it("checking the answer records the provider's status for the studio's own profile", async () => {
    const provider = new FakeSmsProvisioningProvider({ customerProfileStatuses: { [SID]: "approved" } });
    const m = memoryStore({ updatedAt: "snapshot", customerProfileSid: SID, customerId: CUSTOMER, status: "in_review" });
    expect(await refreshCustomerProfile({ actor: OWNER, store: m.store, provider })).toEqual({ ok: true, status: "approved" });
    expect(m.writes).toEqual([[STUDIO, CUSTOMER, "approved"]]);
    expect(await refreshCustomerProfile({ actor: { ...OWNER, role: "practitioner" }, store: m.store, provider })).toEqual({ ok: false });
    expect(await refreshCustomerProfile({ actor: OWNER, store: memoryStore().store, provider })).toEqual({ ok: false });
  });
  it("uses the pre-request version and refuses a stale provider response", async () => {
    const provider = new FakeSmsProvisioningProvider({ customerProfileStatuses: { [SID]: "pending_review" } });
    const m = memoryStore({ updatedAt: "before", customerProfileSid: SID, customerId: CUSTOMER, status: "in_review" });
    m.store.record = async (_, __, status, version) => {
      expect(version).toBe("before");
      expect(status).toBe("pending_review");
      return "conflict";
    };
    expect(await refreshCustomerProfile({ actor: OWNER, store: m.store, provider })).toEqual({ ok: false });
  });
  it("every refusal has owner-facing words", () => {
    for (const r of ["not_owner", "no_waiting_number", "provisioning_off", "not_configured", "unavailable", "already_approved", "in_review", "record_failed", "no_paid_plan", "plan_unreadable"] as const) {
      expect(customerProfileMessage(r).length).toBeGreaterThan(10);
    }
  });
});

describe("the toll-free verification names the business's profile once it is approved", () => {
  const sender = { status: "awaiting_verification", phone_number: "+18445550123" };
  const env = { TWILIO_HONE_NOTIFICATION_EMAIL: "n@hone.test" };
  it("a registered business with an approved profile passes it", async () => {
    const starter = new FakeSmsProvisioningProvider();
    const sid = approvedProfileSid({ updatedAt: "snapshot", customerProfileSid: SID, customerId: CUSTOMER, status: "approved" });
    await startTollFreeVerification({ actor: OWNER, sender, starter, env, businessType: "business", approvedCustomerProfileSid: sid });
    expect(starter.inquiries[0]!.customerProfileSid).toBe(SID);
  });
  it("a profile not yet approved is not passed, and a sole proprietor never passes one", async () => {
    expect(approvedProfileSid({ updatedAt: "snapshot", customerProfileSid: SID, customerId: CUSTOMER, status: "in_review" })).toBeNull();
    expect(approvedProfileSid("error")).toBeNull();
    const starter = new FakeSmsProvisioningProvider();
    await startTollFreeVerification({ actor: OWNER, sender, starter, env, businessType: "sole_proprietor", approvedCustomerProfileSid: SID });
    expect(starter.inquiries[0]).not.toHaveProperty("customerProfileSid");
  });
});

type Recorded = { url: string; method: string; body: string };
let calls: Recorded[] = [];
function stubFetch(res: { status: number; json: unknown }) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? "GET", body: String(init?.body ?? "") });
      return { ok: res.status < 300, status: res.status, json: async () => res.json } as unknown as Response;
    }),
  );
}
describe("twilioCustomerProfileProvider", () => {
  beforeEach(() => {
    calls = [];
    for (const [name, value] of Object.entries(HONE_OPEN_ENV)) vi.stubEnv(name, value);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  const twilio = async () => await import("@/lib/sms/provider/twilio-provider");
  const OK = { status: 201, json: { inquiry_id: "inq_abc", inquiry_session_token: "tok", customer_id: CUSTOMER } };

  it("a new profile is one POST to Customers/Initialize with the primary profile and notification address", async () => {
    stubFetch(OK);
    const out = await (await twilio()).twilioCustomerProfileProvider(US_STUDIO_ACCOUNT).startCustomerProfileInquiry({ primaryProfileSid: PRIMARY, notificationEmail: "n@hone.test", resumeCustomerId: null });
    expect(out).toEqual({ ok: true, session: { inquiryId: "inq_abc", sessionToken: "tok", customerId: CUSTOMER } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toBe("https://trusthub.twilio.com/v1/ComplianceInquiries/Customers/Initialize");
    const form = new URLSearchParams(calls[0]!.body);
    expect(form.get("PrimaryProfileSid")).toBe(PRIMARY);
    expect(form.get("NotificationEmail")).toBe("n@hone.test");
  });
  it("a resume posts to the profile's own Initialize, and an answer for another profile is refused", async () => {
    stubFetch({ status: 200, json: OK.json });
    expect((await (await twilio()).twilioCustomerProfileProvider(US_STUDIO_ACCOUNT).startCustomerProfileInquiry({ primaryProfileSid: PRIMARY, notificationEmail: "n@hone.test", resumeCustomerId: CUSTOMER })).ok).toBe(true);
    expect(calls[0]!.url).toBe(`https://trusthub.twilio.com/v1/ComplianceInquiries/Customers/${CUSTOMER}/Initialize`);
    const other = CUSTOMER.replace(SID, `BU${"c".repeat(32)}`);
    expect(await (await twilio()).twilioCustomerProfileProvider(US_STUDIO_ACCOUNT).startCustomerProfileInquiry({ primaryProfileSid: PRIMARY, notificationEmail: "n@hone.test", resumeCustomerId: other })).toMatchObject({ ok: false, code: "provider_resource_mismatch" });
  });
  it("a response without a well-formed customer id is unparseable", async () => {
    stubFetch({ status: 201, json: { ...OK.json, customer_id: "BU123" } });
    expect(await (await twilio()).twilioCustomerProfileProvider(US_STUDIO_ACCOUNT).startCustomerProfileInquiry({ primaryProfileSid: PRIMARY, notificationEmail: "n@hone.test", resumeCustomerId: null })).toMatchObject({ ok: false, code: "provider_response_unparseable" });
  });
  it.each([
    ["draft", "draft"],
    ["pending-review", "pending_review"],
    ["in-review", "in_review"],
    ["twilio-approved", "approved"],
    ["twilio-rejected", "rejected"],
    ["something-new", null],
  ] as const)("reads status %s as %s, GET only", async (raw, mapped) => {
    stubFetch({ status: 200, json: { sid: SID, status: raw } });
    expect(await (await twilio()).twilioCustomerProfileProvider(US_STUDIO_ACCOUNT).readCustomerProfile({ customerProfileSid: SID })).toEqual({ ok: true, status: mapped });
    expect(calls[0]).toMatchObject({ method: "GET", url: `https://trusthub.twilio.com/v1/CustomerProfiles/${SID}` });
  });
  it("the toll-free form names the profile only when one is given", async () => {
    stubFetch({ status: 201, json: { inquiry_id: "inq_x", inquiry_session_token: "t" } });
    const { twilioTollfreeInquiryStarter } = await twilio();
    await twilioTollfreeInquiryStarter(US_STUDIO_ACCOUNT).startTollfreeInquiry({ phoneNumber: "+18445550123", notificationEmail: "n@hone.test", businessType: "business", customerProfileSid: SID });
    await twilioTollfreeInquiryStarter(US_STUDIO_ACCOUNT).startTollfreeInquiry({ phoneNumber: "+18445550123", notificationEmail: "n@hone.test", businessType: "business" });
    expect(new URLSearchParams(calls[0]!.body).get("CustomerProfileSid")).toBe(SID);
    expect(new URLSearchParams(calls[1]!.body).has("CustomerProfileSid")).toBe(false);
  });
});

describe("the business profile writes only with the live provider (previews share the production database)", () => {
  it("both profile actions return before any provider or write unless provisioning is live", () => {
    const src = readFileSync("app/(app)/settings/integrations/text-messaging/actions.ts", "utf8");
    const start = src.slice(src.indexOf("export async function startCustomerProfileAction"), src.indexOf("export async function refreshCustomerProfileAction"));
    expect(start).toContain("const form = await formAccount(admin, studio.id, practitioner.user_id);");
    expect(start).toContain('provider: form?.kind === "live" ? twilioCustomerProfileProvider(form.account,');
    expect(start).toContain('access ? async () => !!filing && canFileNow(admin, form.account, access, filing) : undefined,');
    expect(src).toContain('sameAccount(current, account) && pickerProviderKind(process.env) === "live"');
    expect(src).toContain('(await access.recheck(stage)) === "ok"');
    expect(start).toContain(') : null,');
    expect(start).toContain('filing = step === "correction" ? "correction" : "filing";');
    expect(start).not.toContain("fakeSmsProvisioningProvider");
    const refresh = src.slice(src.indexOf("export async function refreshCustomerProfileAction"));
    expect(refresh.indexOf("studioTwilioAccount(admin, studio.id)")).toBeLessThan(refresh.indexOf("refreshCustomerProfile("));
    expect(refresh).not.toContain("fakeSmsProvisioningProvider");
  });
});
