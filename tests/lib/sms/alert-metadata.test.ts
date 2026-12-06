import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const SOURCE_PATH = path.resolve(
  __dirname,
  "../../../lib/sms/send-appointment.ts",
);
const SOURCE = readFileSync(SOURCE_PATH, "utf8");

describe("SMS appointment failure path stamps studio_id on ops alerts", () => {
  it("every logSmsFailure call inside sendOne passes studioId", () => {
    const logFailureCalls = SOURCE.match(/logSmsFailure\(\{[\s\S]*?\}\);/g) ?? [];
    expect(logFailureCalls.length).toBeGreaterThanOrEqual(2);
    for (const call of logFailureCalls) {
      expect(call).toMatch(/studioId:\s*args\.studio\.id/);
    }
  });

  it("does not leak studioId from passesConsentGate's logic path", () => {
    const consentFn =
      SOURCE.match(/function passesConsentGate[\s\S]*?\n\}/)?.[0] ?? "";
    expect(consentFn).not.toMatch(/studio\.id/);
  });
});
