import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
import { HONE_OPEN_ENV, US_STUDIO_ACCOUNT } from "../../fixtures/twilio-accounts";
import { startTollFreeVerification, verificationStartMessage } from "@/lib/sms/toll-free-verification";

const NUMBER = "+18445550123";
const ENV = { TWILIO_HONE_NOTIFICATION_EMAIL: "texting-verifications@hone.test" };
const OWNER = { role: "owner", studioId: "11111111-1111-4111-8111-111111111111" };
const waiting = { status: "awaiting_verification", phone_number: NUMBER };

describe("starting a toll-free verification inside Hone", () => {
  it("opens a session for the studio's own waiting number, with Hone's notification address", async () => {
    const starter = new FakeSmsProvisioningProvider();
    const out = await startTollFreeVerification({ actor: OWNER, sender: waiting, starter, env: ENV, businessType: "business" });
    expect(out).toEqual({ ok: true, sessionId: expect.stringMatching(/^inq_/), sessionToken: expect.any(String) });
    expect(starter.inquiries).toEqual([{ phoneNumber: NUMBER, notificationEmail: ENV.TWILIO_HONE_NOTIFICATION_EMAIL, businessType: "business" }]);
  });
  it("a sole proprietor gets the sole-proprietor pathway", async () => {
    const starter = new FakeSmsProvisioningProvider();
    expect((await startTollFreeVerification({ actor: OWNER, sender: waiting, starter, env: ENV, businessType: "sole_proprietor" })).ok).toBe(true);
    expect(starter.inquiries[0]!.businessType).toBe("sole_proprietor");
  });
  it("a rejected number can be submitted again while it is still active", async () => {
    const starter = new FakeSmsProvisioningProvider();
    expect((await startTollFreeVerification({ actor: OWNER, sender: { status: "active", phone_number: NUMBER }, starter, env: ENV, businessType: "business" })).ok).toBe(true);
  });
  it.each([
    ["a non-owner", { ...OWNER, role: "practitioner" }, waiting, "business", ENV, "not_owner"],
    ["no number", OWNER, null, "business", ENV, "no_waiting_number"],
    ["a local number", OWNER, { status: "active", phone_number: "+14165550123" }, "business", ENV, "no_waiting_number"],
    ["a number still being set up", OWNER, { status: "provisioning", phone_number: NUMBER }, "business", ENV, "no_waiting_number"],
    ["an unknown business type", OWNER, waiting, "llc", ENV, "invalid_input"],
    ["no notification address", OWNER, waiting, "business", {}, "not_configured"],
    ["a malformed notification address", OWNER, waiting, "business", { TWILIO_HONE_NOTIFICATION_EMAIL: "nope" }, "not_configured"],
  ] as const)("refuses %s without calling the provider", async (_l, actor, sender, businessType, env, reason) => {
    const starter = new FakeSmsProvisioningProvider();
    expect(await startTollFreeVerification({ actor, sender, starter, env, businessType })).toEqual({ ok: false, reason });
    expect(starter.inquiries).toEqual([]);
  });
  it("refuses when provisioning is off", async () => {
    expect(await startTollFreeVerification({ actor: OWNER, sender: waiting, starter: null, env: ENV, businessType: "business" })).toEqual({ ok: false, reason: "provisioning_off" });
  });
  it("a correction sends no business type, so the answer in Twilio's form is not replaced, and keeps an approved business profile", async () => {
    const starter = new FakeSmsProvisioningProvider();
    expect((await startTollFreeVerification({ actor: OWNER, sender: waiting, starter, env: ENV, businessType: "", correction: true, approvedCustomerProfileSid: "BU1" })).ok).toBe(true);
    expect(starter.inquiries[0]).toMatchObject({ businessType: null, customerProfileSid: "BU1" });
  });
  it("Twilio refusing to open the request (409) is its own answer, not an outage", async () => {
    const starter = new FakeSmsProvisioningProvider({ tollfreeRequestClosed: true });
    expect(await startTollFreeVerification({ actor: OWNER, sender: waiting, starter, env: ENV, businessType: "business" })).toEqual({ ok: false, reason: "closed_by_twilio" });
  });
  it("a provider failure is reported as unavailable", async () => {
    const starter = new FakeSmsProvisioningProvider({ tollfreeInquiryFails: "provider_unavailable" });
    expect(await startTollFreeVerification({ actor: OWNER, sender: waiting, starter, env: ENV, businessType: "business" })).toEqual({ ok: false, reason: "unavailable" });
  });
  it("every refusal has owner-facing words that say email keeps working where it matters", () => {
    for (const r of ["not_owner", "no_waiting_number", "invalid_input", "provisioning_off", "not_configured", "rate_limited", "in_review", "approved", "with_hone", "unavailable"] as const) {
      expect(verificationStartMessage(r).length).toBeGreaterThan(10);
    }
    expect(verificationStartMessage("unavailable")).toContain("Your email settings stay the same.");
    expect(verificationStartMessage("unavailable")).not.toMatch(/still go out/i);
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
describe("twilioTollfreeInquiryStarter", () => {
  beforeEach(() => {
    calls = [];
    for (const [name, value] of Object.entries(HONE_OPEN_ENV)) vi.stubEnv(name, value);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  const starter = async () => (await import("@/lib/sms/provider/twilio-provider")).twilioTollfreeInquiryStarter(US_STUDIO_ACCOUNT);
  const OK = { status: 201, json: { inquiry_id: "inq_abc", inquiry_session_token: "tok_xyz", registration_id: "HH" + "c".repeat(32) } };

  it("initializes a toll-free inquiry for the number with Hone's notification address, one POST", async () => {
    stubFetch(OK);
    const out = await (await starter()).startTollfreeInquiry({ phoneNumber: NUMBER, notificationEmail: "n@hone.test", businessType: "business" });
    expect(out).toEqual({ ok: true, session: { inquiryId: "inq_abc", sessionToken: "tok_xyz", registrationId: "HH" + "c".repeat(32) } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toBe("https://trusthub.twilio.com/v1/ComplianceInquiries/Tollfree/Initialize");
    const form = new URLSearchParams(calls[0]!.body);
    expect(form.get("TollfreePhoneNumber")).toBe(NUMBER);
    expect(form.get("NotificationEmail")).toBe("n@hone.test");
    expect(form.has("BusinessType")).toBe(false);
  });
  it("a sole proprietor is sent as SOLE_PROPRIETOR", async () => {
    stubFetch(OK);
    await (await starter()).startTollfreeInquiry({ phoneNumber: NUMBER, notificationEmail: "n@hone.test", businessType: "sole_proprietor" });
    expect(new URLSearchParams(calls[0]!.body).get("BusinessType")).toBe("SOLE_PROPRIETOR");
  });
  it("a response without the session is unparseable, and an HTTP error maps like every other call", async () => {
    stubFetch({ status: 201, json: { inquiry_id: "inq_abc" } });
    expect(await (await starter()).startTollfreeInquiry({ phoneNumber: NUMBER, notificationEmail: "n@hone.test", businessType: "business" })).toMatchObject({ ok: false, code: "provider_response_unparseable" });
    stubFetch({ status: 401, json: {} });
    expect(await (await starter()).startTollfreeInquiry({ phoneNumber: NUMBER, notificationEmail: "n@hone.test", businessType: "business" })).toMatchObject({ ok: false, code: "provider_unauthorized" });
  });
  it("HTTP 409 means the request takes no changes: one POST, no retry", async () => {
    stubFetch({ status: 409, json: {} });
    expect(await (await starter()).startTollfreeInquiry({ phoneNumber: NUMBER, notificationEmail: "n@hone.test", businessType: null })).toEqual({ ok: false, code: "tollfree_request_closed", retryable: false });
    expect(calls).toHaveLength(1);
    expect(new URLSearchParams(calls[0]!.body).has("BusinessType")).toBe(false);
  });
});

describe("the session token stays out of storage and logs", () => {
  it("neither the action nor the component logs or stores the session", () => {
    for (const f of [
      "lib/sms/toll-free-verification.ts",
      "app/(app)/settings/integrations/text-messaging/TollFreeVerification.tsx",
      "app/(app)/settings/integrations/text-messaging/actions.ts",
    ]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/console\.|localStorage|sessionStorage|document\.cookie/);
      expect(src, f).not.toMatch(/\.(insert|upsert|update)\(/);
    }
  });
});

describe("checking the carrier's answer reads the live provider only", () => {
  it("returns before any sync unless provisioning is live, and never reads the fake (previews share the production database)", () => {
    const src = readFileSync("app/(app)/settings/integrations/text-messaging/actions.ts", "utf8");
    const fn = src.slice(src.indexOf("export async function refreshTollFreeVerificationAction"));
    const gate = fn.indexOf("if (!check) return { ok: false };");
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(fn.indexOf("await check()"));
    expect(fn).not.toContain("fakeSmsProvisioningProvider");
    const check = src.slice(src.indexOf("async function answerCheck"), src.indexOf("async function checkCampaignAfterSetup"));
    expect(check).toContain("const reader = await studioStatusReader(admin, studioId);");
    expect(check).toContain("return reader && (async () => {");
    expect(check).toContain("(await syncStudioCampaignBinding({ admin, ...reader, studioId })).result");
  });
});
