import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runStartMobileVerification, type VerificationContextResolver } from "@/lib/waitlist/mobile-verification-flow";
import { FakeMobileVerificationProvider } from "@/lib/waitlist/mobile-verification";
vi.unmock("@/lib/sms/studio-allowlist");
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({ rpc: async () => ({ data: "verified", error: null }) }),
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
const resolves: VerificationContextResolver = async () => ({
  entryId: "11111111-1111-4111-8111-111111111111",
  studioId: RESOLVED_STUDIO,
  storedPhone: "+16045550123",
});
const AUTH = { capability: "a".repeat(64), studioId: CLAIMED_STUDIO };
const fake = new FakeMobileVerificationProvider();
beforeEach(() => {
  vi.restoreAllMocks();
  fake.reset();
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
  it("an unset allowlist sends nothing", async () => {
    const { out, spy } = await startWith(undefined);
    expect(out.ok).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });
  it("allowlisting only the CLAIMED studio sends nothing: the gate keys on the resolved studio", async () => {
    const { out, spy } = await startWith(CLAIMED_STUDIO);
    expect(out.ok).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });
  it("the refusal is the same answer as an unresolved authorization", async () => {
    const { out } = await startWith(undefined);
    const unresolved = await runStartMobileVerification(AUTH, async () => null, new Headers(), fake);
    expect(out).toEqual(unresolved);
  });
});
