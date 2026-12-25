import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runStartMobileVerification, type VerificationContextResolver } from "@/lib/waitlist/mobile-verification-flow";
import { FakeMobileVerificationProvider } from "@/lib/waitlist/mobile-verification";
vi.unmock("@/lib/sms/studio-allowlist");
let ownSenderRows: unknown = [];
let ownSenderError: unknown = null;
let sharedRequest: unknown = { state: "not_requested" };
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string) =>
      fn === "resolve_approved_studio_sms_sender" ? { data: ownSenderRows, error: ownSenderError }
      : fn === "studio_sms_shared_number_state" ? { data: sharedRequest, error: null }
      : { data: "verified", error: null },
  }),
}));
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({
  lookupPhoneWideSuppression: async () => ({ ok: true, suppressed: false }),
}));
vi.mock("@/lib/rate-limit/public", () => ({
  limitMobileVerificationIp: async () => ({ allowed: true }),
  limitMobileVerificationEntry: async () => ({ allowed: true }),
}));
const RESOLVED_STUDIO = "22222222-2222-4222-8222-222222222222";
const CLAIMED_STUDIO = "33333333-3333-4333-8333-333333333333";
let storedPhone = "+16045550123";
const resolves: VerificationContextResolver = async () => ({
  entryId: "11111111-1111-4111-8111-111111111111",
  studioId: RESOLVED_STUDIO,
  storedPhone,
});
const AUTH = { capability: "a".repeat(64), studioId: CLAIMED_STUDIO };
const fake = new FakeMobileVerificationProvider();
beforeEach(() => {
  vi.restoreAllMocks();
  fake.reset();
  ownSenderRows = [];
  ownSenderError = null;
  sharedRequest = { state: "not_requested" };
  storedPhone = "+16045550123";
});
afterEach(() => vi.unstubAllEnvs());
async function startWith(allowlist: string | undefined) {
  if (allowlist !== undefined) vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", allowlist);
  else vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", "");
  const spy = vi.spyOn(fake, "start");
  const out = await runStartMobileVerification(AUTH, resolves, new Headers(), fake);
  return { out, spy };
}
describe("Verify start is behind the SMS studio allowlist", () => {
  it("an allowlisted resolved studio starts a challenge", async () => {
    const { out, spy } = await startWith(RESOLVED_STUDIO);
    expect(out.ok).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
  });
  it("HON-93 (12 Dec): an unset allowlist admits no studio to the shared number, so Verify does not start", async () => {
    const { out, spy } = await startWith(undefined);
    expect(out.ok).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });
  it("a set but malformed allowlist sends nothing (fails closed)", async () => {
    const { out, spy } = await startWith(`${RESOLVED_STUDIO},`);
    expect(out.ok).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });
  it("allowlisting only the CLAIMED studio sends nothing: the gate keys on the resolved studio", async () => {
    const { out, spy } = await startWith(CLAIMED_STUDIO);
    expect(out.ok).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });
  it("the refusal is the same answer as an unresolved authorization", async () => {
    const { out } = await startWith(CLAIMED_STUDIO);
    const unresolved = await runStartMobileVerification(AUTH, async () => null, new Headers(), fake);
    expect(out).toEqual(unresolved);
  });
});
describe("Sam 11 Dec 2026 (decision 1): a studio with its own approved number starts Verify without the allowlist", () => {
  it("not allowlisted, one approved unpaused sender: starts a challenge", async () => {
    ownSenderRows = [{ messaging_service_sid: `MG${"7".repeat(32)}`, phone_number: "+16045550111" }];
    const { out, spy } = await startWith(CLAIMED_STUDIO);
    expect(out.ok).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
  });
  it("not allowlisted and no approved sender (or a paused one, which resolves no row): sends nothing", async () => {
    ownSenderRows = [];
    const { out, spy } = await startWith(CLAIMED_STUDIO);
    expect(out.ok).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });
  it("an unreadable or ambiguous sender answer fails closed", async () => {
    for (const rows of [null, "x", [{}, {}]]) {
      ownSenderRows = rows;
      const { out, spy } = await startWith(CLAIMED_STUDIO);
      expect(out.ok).toBe(false);
      expect(spy).not.toHaveBeenCalled();
    }
  });
  it("a sender read that errors fails closed, even when it also returns one row", async () => {
    ownSenderRows = [{ messaging_service_sid: `MG${"7".repeat(32)}`, phone_number: "+16045550111" }];
    ownSenderError = { message: "read failed" };
    const { out, spy } = await startWith(CLAIMED_STUDIO);
    expect(out.ok).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });
});
describe("a studio Hone approved for the shared number on request starts Verify without the allowlist", () => {
  const request = (state: string) => ({ state, request_id: "44444444-4444-4444-8444-444444444444", requested_at: "2026-12-21T20:00:00Z", reason: null });
  it("approved: starts a challenge", async () => {
    sharedRequest = request("approved");
    const { out, spy } = await startWith(CLAIMED_STUDIO);
    expect(out.ok).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
  });
  it.each(["awaiting_approval", "declined", "not_requested", "surprise"])("%s: sends nothing", async (state) => {
    sharedRequest = request(state);
    const { out, spy } = await startWith(CLAIMED_STUDIO);
    expect(out.ok).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });
  it("a malformed allowlist still stops every studio on the shared number", async () => {
    sharedRequest = request("approved");
    const { out, spy } = await startWith(`${RESOLVED_STUDIO},`);
    expect(out.ok).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });
});
describe("Verify start goes only to a phone the studio's texts may reach", () => {
  const US_PHONE = "+12125550123";
  const own = (phone_number: string) => [{ messaging_service_sid: `MG${"7".repeat(32)}`, phone_number }];
  const approved = { state: "approved", request_id: "44444444-4444-4444-8444-444444444444", requested_at: "2026-12-21T20:00:00Z", reason: null };
  it("a listed studio on the shared Canadian number: a US phone gets no code", async () => {
    storedPhone = US_PHONE;
    const { out, spy } = await startWith(RESOLVED_STUDIO);
    expect(out).toEqual({ ok: false, code: "not_proved" });
    expect(spy).not.toHaveBeenCalled();
  });
  it("a studio Hone approved for the shared number: a US phone gets no code", async () => {
    storedPhone = US_PHONE;
    sharedRequest = approved;
    const { out, spy } = await startWith(CLAIMED_STUDIO);
    expect(out).toEqual({ ok: false, code: "not_proved" });
    expect(spy).not.toHaveBeenCalled();
  });
  it.each([
    ["US number, US phone", "+18885550111", US_PHONE],
    ["US number, Canadian phone", "+18885550111", "+16045550123"],
    ["Canadian number, US phone", "+16045550111", US_PHONE],
  ])("a studio's own approved number reaches both countries, as its texts do: %s", async (_label, number, phone) => {
    ownSenderRows = own(number);
    storedPhone = phone;
    const { out, spy } = await startWith(RESOLVED_STUDIO);
    expect(out.ok).toBe(true);
    expect(spy).toHaveBeenCalledWith({ e164: phone, studioId: RESOLVED_STUDIO });
  });
  it("a phone outside Canada and the US gets no code, even from an own number", async () => {
    ownSenderRows = own("+18885550111");
    storedPhone = "+442079460123";
    const { out, spy } = await startWith(RESOLVED_STUDIO);
    expect(out.ok).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });
});
