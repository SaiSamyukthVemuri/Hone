import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const served = vi.hoisted(() => ({ now: true as boolean | "throws", asked: [] as string[] }));
vi.mock("@/lib/sms/studio-sender", () => ({
  legacyAccountServes: async (_admin: unknown, studioId: string) => {
    served.asked.push(studioId);
    if (served.now === "throws") throw new Error("down");
    return served.now;
  },
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
import { TwilioVerifyProvider } from "@/lib/waitlist/mobile-verification/twilio-verify-provider";
import { LEGACY_ENV, HONE_OPEN_ENV } from "../../../fixtures/twilio-accounts";

const STUDIO = "22222222-2222-4222-8222-222222222222";
const to = { e164: "+16045550123", studioId: STUDIO };
const request = vi.fn(async (url: string) => new Response(JSON.stringify({ status: url.endsWith("VerificationCheck") ? "approved" : "pending" }), { status: 200 }));
beforeEach(() => {
  served.asked.length = 0;
  request.mockClear();
  for (const [name, value] of Object.entries({ ...LEGACY_ENV, ...HONE_OPEN_ENV, HONE_MOBILE_VERIFICATION_LIVE: "true", TWILIO_VERIFY_SERVICE_SID: "VAtest", VERCEL_ENV: "production" })) vi.stubEnv(name, value);
  vi.stubGlobal("fetch", request);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("codes leave the older account only, whoever calls the sender", () => {
  it.each([false, "throws"] as const)("a studio that account does not serve (%s): no code is sent or checked, on any account", async (now) => {
    served.now = now;
    expect(await new TwilioVerifyProvider().start(to)).toBe("unavailable");
    expect(await new TwilioVerifyProvider().check(to, "123456")).toBe("unavailable");
    expect(request).not.toHaveBeenCalled();
    expect(served.asked).toEqual([STUDIO, STUDIO]);
  });
  it("control: a studio it serves gets its code sent and checked", async () => {
    served.now = true;
    expect(await new TwilioVerifyProvider().start(to)).toBe("started");
    expect(await new TwilioVerifyProvider().check(to, "123456")).toBe("approved");
    expect(request).toHaveBeenCalledTimes(2);
  });
});
