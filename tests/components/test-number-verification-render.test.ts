import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
vi.mock("@/app/(app)/settings/integrations/text-messaging/actions", () => ({
  sendTestNumberCodeAction: async () => ({ ok: false, message: "x" }),
  checkTestNumberCodeAction: async () => ({ ok: false, message: "x" }),
}));
const { renderToStaticMarkup } = await import("react-dom/server");
const { createElement } = await import("react");
const { TestNumberVerification } = await import("@/app/(app)/settings/integrations/text-messaging/TestNumberVerification");
const { testCodeMessage } = await import("@/lib/sms/sender-picker-copy");
const { pickerVerificationProvider } = await import("@/lib/sms/test-phone-verification");
const { TwilioVerifyProvider } = await import("@/lib/waitlist/mobile-verification");
describe("the code step", () => {
  it("starts with the number field and a send button, and NO verification id for the setup form to submit", () => {
    const html = renderToStaticMarkup(createElement(TestNumberVerification) as ReactNode);
    expect(html).toContain('name="testDestination"');
    expect(html).toContain("Text me a code");
    expect(html).not.toContain('name="testVerificationId"');
    expect(html).not.toContain('name="testCode"');
  });
  it("says what happened for every outcome, and never repeats the number", () => {
    expect(testCodeMessage({ ok: true, step: "sent" })).toBe("We texted a code to that number. Enter it within 10 minutes.");
    expect(testCodeMessage({ ok: true, step: "verified" })).toBe("Mobile number verified.");
    for (const reason of ["invalid_number", "unavailable", "rate_limited", "not_owner", "send_failed", "wrong_code", "expired", "too_many_attempts", "not_found", "invalid_input", "sender_not_ready", "not_allowlisted"] as const) {
      const m = testCodeMessage({ ok: false, reason });
      expect(m.length).toBeGreaterThan(10);
      expect(m).not.toMatch(/\+1|\d{7}/);
    }
    expect(testCodeMessage({ ok: false, reason: "rate_limited" })).toBe("Too many codes for now. Try again in an hour.");
  });
});
describe("#1998's controls: the code step sends nothing by any ungated path", () => {
  it("allowlist refusal has its own message", async () => {
    const { pickerMessage } = await import("@/lib/sms/sender-picker-copy");
    expect(pickerMessage({ ok: false, result: "refused", reason: "studio_not_allowlisted" })).toMatch(/^Texting is not switched on for your studio yet/);
  });
  it("only lib/sms/test-phone-verification.ts reaches Verify (through its index, listed in #1998's guard); nothing sends a provisioning test", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("lib/sms/test-phone-verification.ts", "utf8").match(/from "@\/lib\/waitlist\/mobile-verification[^"]*"/g)).toEqual([
      'from "@/lib/waitlist/mobile-verification"',
    ]);
    for (const f of [
      "lib/sms/sender-picker.ts",
      "app/(app)/settings/integrations/text-messaging/TestNumberVerification.tsx",
      "app/(app)/settings/integrations/text-messaging/actions.ts",
    ]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/mobile-verification|sendProvisioningTest\(|\.start\(\{\s*e164/);
    }
  });
});
describe("the Verify provider: the fenced live adapter only when live Verify is armed, otherwise none (fail closed)", () => {
  const ARMED = {
    HONE_MOBILE_VERIFICATION_LIVE: "true",
    TWILIO_ACCOUNT_SID: "AC1",
    TWILIO_AUTH_TOKEN: "t",
    TWILIO_VERIFY_SERVICE_SID: "VA1",
  };
  const withEnv = (env: Record<string, string>, fn: () => void) => {
    for (const k of Object.keys(ARMED)) vi.stubEnv(k, "");
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    try { fn(); } finally { vi.unstubAllEnvs(); }
  };
  it("unarmed, or armed without any one piece: null, so nothing is stored or sent", () => {
    withEnv({}, () => expect(pickerVerificationProvider("live", "ca")).toBeNull());
    for (const drop of Object.keys(ARMED)) {
      const env: Record<string, string> = { ...ARMED };
      delete env[drop];
      withEnv(env, () => expect(pickerVerificationProvider("live", "ca"), drop).toBeNull());
    }
  });
  it("armed: the live Twilio Verify adapter (which fences every request), never the fake", () => {
    withEnv(ARMED, () => expect(pickerVerificationProvider("live", "ca")).toBeInstanceOf(TwilioVerifyProvider));
  });
  it("a US studio starts no code text, because code texts go out from the Canadian account", () => {
    withEnv(ARMED, () => expect(pickerVerificationProvider("live", "us")).toBeNull());
  });
  it("armed Verify but provisioning fake or off (HONE_SMS_CANADIAN_OWN_NUMBERS unset): null, so no real code text goes out", () => {
    withEnv(ARMED, () => {
      expect(pickerVerificationProvider("fake", "ca")).toBeNull();
      expect(pickerVerificationProvider(null, "ca")).toBeNull();
    });
  });
});
