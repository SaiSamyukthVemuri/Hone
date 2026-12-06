import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

// Sam, 6 Dec: before any test text, the owner proves the number they typed with a one-time code. What the step renders, what each
// refusal says, and that no live code sender exists yet (fail closed: the picker cannot complete until one is approved and fenced).

vi.mock("@/app/(app)/settings/integrations/text-messaging/actions", () => ({
  sendTestNumberCodeAction: async () => ({ ok: false, message: "x" }),
  checkTestNumberCodeAction: async () => ({ ok: false, message: "x" }),
}));

const { renderToStaticMarkup } = await import("react-dom/server");
const { createElement } = await import("react");
const { TestNumberVerification } = await import("@/app/(app)/settings/integrations/text-messaging/TestNumberVerification");
const { testCodeMessage } = await import("@/lib/sms/sender-picker-copy");
const { pickerVerificationProvider } = await import("@/lib/sms/sender-picker");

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
    expect(testCodeMessage({ ok: true, step: "verified" })).toBe("Number verified.");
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

  it("the verification code path uses no Verify provider and no provisioning test send", async () => {
    const { readFileSync } = await import("node:fs");
    // lib/sms/test-phone-verification.ts takes the Verify boundary's TYPE only; it is listed in #1998's guard when the branches meet.
    expect(readFileSync("lib/sms/test-phone-verification.ts", "utf8").match(/from "@\/lib\/waitlist\/mobile-verification[^"]*"/g)).toEqual([
      'from "@/lib/waitlist/mobile-verification/types"',
    ]);
    expect(readFileSync("lib/sms/test-phone-verification.ts", "utf8")).toMatch(/import type \{ MobileVerificationProvider \} from "@\/lib\/waitlist\/mobile-verification\/types";/);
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

describe("no Verify provider is wired yet: fail closed", () => {
  it.each([
    ["live armed", { HONE_SMS_PROVISIONING_LIVE: "true", TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t" }],
    ["fake allowed", { HONE_SMS_PROVISIONING_FAKE: "allow" }],
    ["nothing", {}],
  ])("%s: null", (_n, env) => {
    expect(pickerVerificationProvider(env)).toBeNull();
  });
});
