import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const country = vi.hoisted(() => ({ now: "US" as string, asked: [] as string[] }));
vi.mock("@/lib/sms/studio-country", () => ({
  readStudioSmsCountry: async (_admin: unknown, studioId: string) => {
    country.asked.push(studioId);
    if (country.now === "throws") throw new Error("down");
    return country.now;
  },
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
import { TwilioVerifyProvider } from "@/lib/waitlist/mobile-verification/twilio-verify-provider";
import { CA_ACCOUNT_ENV, US_OPEN_ENV } from "../../../fixtures/us-twilio-account";

const STUDIO = "22222222-2222-4222-8222-222222222222";
const to = { e164: "+16045550123", studioId: STUDIO };
const request = vi.fn(async (url: string) => new Response(JSON.stringify({ status: url.endsWith("VerificationCheck") ? "approved" : "pending" }), { status: 200 }));
beforeEach(() => {
  country.asked.length = 0;
  request.mockClear();
  for (const [name, value] of Object.entries({ ...CA_ACCOUNT_ENV, ...US_OPEN_ENV, HONE_MOBILE_VERIFICATION_LIVE: "true", TWILIO_VERIFY_SERVICE_SID: "VAtest", VERCEL_ENV: "production" })) vi.stubEnv(name, value);
  vi.stubGlobal("fetch", request);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("the code sender itself refuses a studio that is not Canadian, whoever calls it", () => {
  it.each(["US", "missing", "read_failed", "throws"])("country %s: no code is sent or checked, on either account", async (now) => {
    country.now = now;
    expect(await new TwilioVerifyProvider().start(to)).toBe("unavailable");
    expect(await new TwilioVerifyProvider().check(to, "123456")).toBe("unavailable");
    expect(request).not.toHaveBeenCalled();
    expect(country.asked).toEqual([STUDIO, STUDIO]);
  });
  it("control: a Canadian studio's code is sent and checked", async () => {
    country.now = "CA";
    expect(await new TwilioVerifyProvider().start(to)).toBe("started");
    expect(await new TwilioVerifyProvider().check(to, "123456")).toBe("approved");
    expect(request).toHaveBeenCalledTimes(2);
  });
});
