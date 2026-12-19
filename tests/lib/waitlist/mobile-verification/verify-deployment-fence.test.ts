import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TwilioVerifyProvider } from "@/lib/waitlist/mobile-verification/twilio-verify-provider";
let posts: string[] = [];
beforeEach(() => {
  posts = [];
  vi.stubEnv("HONE_MOBILE_VERIFICATION_LIVE", "true");
  vi.stubEnv("TWILIO_ACCOUNT_SID", "ACtest0000000000000000000000000000");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "authtoken-not-real");
  vi.stubEnv("TWILIO_VERIFY_SERVICE_SID", "VAtest0000000000000000000000000000");
  vi.stubEnv("HONE_SMS_NON_PRODUCTION_SENDS", "");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL) => {
      posts.push(String(url));
      return { status: 201, json: async () => ({ status: "pending" }) } as unknown as Response;
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
describe("the live Verify adapter honours the deployment fence", () => {
  for (const env of ["preview", "development"]) {
    it(`start on a ${env} deployment makes no request and reports unavailable`, async () => {
      vi.stubEnv("VERCEL_ENV", env);
      expect(await new TwilioVerifyProvider().start({ e164: "+16045550123" })).toBe("unavailable");
      expect(posts).toEqual([]);
    });
  }
  it("start on production reaches the provider", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    expect(await new TwilioVerifyProvider().start({ e164: "+16045550123" })).toBe("started");
    expect(posts).toHaveLength(1);
  });
  it("start on a preview an operator deliberately opened reaches the provider", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("HONE_SMS_NON_PRODUCTION_SENDS", "allow");
    expect(await new TwilioVerifyProvider().start({ e164: "+16045550123" })).toBe("started");
  });
});
