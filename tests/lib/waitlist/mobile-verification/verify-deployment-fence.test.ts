import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TwilioVerifyProvider } from "@/lib/waitlist/mobile-verification/twilio-verify-provider";

// HON-93: a Twilio Verify challenge is a real text on Hone's one Twilio account. It honours the same deployment fence as every other
// outbound SMS (lib/sms/twilio.ts outboundSmsFence): a preview deployment carrying live credentials sends nothing unless an operator
// deliberately set HONE_SMS_NON_PRODUCTION_SENDS=allow on it. The fence sits in the adapter, so it covers every caller of the live
// Verify provider (the waitlist flow and any owner-number verification built on it).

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
      expect(await new TwilioVerifyProvider().start({ e164: "+15555550123" })).toBe("unavailable");
      expect(posts).toEqual([]);
    });
  }

  it("start on production reaches the provider", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    expect(await new TwilioVerifyProvider().start({ e164: "+15555550123" })).toBe("started");
    expect(posts).toHaveLength(1);
  });

  it("start on a preview an operator deliberately opened reaches the provider", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("HONE_SMS_NON_PRODUCTION_SENDS", "allow");
    expect(await new TwilioVerifyProvider().start({ e164: "+15555550123" })).toBe("started");
  });
});
