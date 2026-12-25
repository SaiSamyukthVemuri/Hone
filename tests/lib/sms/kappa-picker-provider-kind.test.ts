import { afterEach, describe, expect, it, vi } from "vitest";
import { pickerProviderKind } from "@/lib/sms/sender-picker";
import { outboundSmsFence } from "@/lib/sms/twilio";

const LIVE = { HONE_SMS_CANADIAN_OWN_NUMBERS: "true", TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t" };

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Kappa owner acceptance: number setup runs on the fake provider, never Twilio", () => {
  it("is fake under Kappa even with live provisioning armed and Twilio credentials set", () => {
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
    expect(pickerProviderKind(LIVE, "ca")).toBe("fake");
    expect(pickerProviderKind({ ...LIVE, VERCEL_ENV: "production" }, "ca")).toBe("fake");
    expect(pickerProviderKind({}, "ca")).toBe("fake");
  });

  it("refuses every outbound send under Kappa, even on production with non-production sends allowed", () => {
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
    expect(outboundSmsFence({ VERCEL_ENV: "production" } as unknown as NodeJS.ProcessEnv)).toEqual({ allowed: false, reason: "non_production_deployment" });
    expect(outboundSmsFence({ VERCEL_ENV: "preview", HONE_SMS_NON_PRODUCTION_SENDS: "allow" } as unknown as NodeJS.ProcessEnv).allowed).toBe(false);
    expect(outboundSmsFence({} as unknown as NodeJS.ProcessEnv).allowed).toBe(false);
  });

  it("without Kappa the existing choice is unchanged", () => {
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "");
    expect(pickerProviderKind(LIVE, "ca")).toBe("live");
    expect(pickerProviderKind({ HONE_SMS_PROVISIONING_FAKE: "allow" }, "ca")).toBe("fake");
    expect(pickerProviderKind({ HONE_SMS_PROVISIONING_FAKE: "allow", VERCEL_ENV: "preview" }, "ca")).toBeNull();
    expect(pickerProviderKind({}, "ca")).toBeNull();
    expect(outboundSmsFence({ VERCEL_ENV: "production" } as unknown as NodeJS.ProcessEnv).allowed).toBe(true);
  });
});
