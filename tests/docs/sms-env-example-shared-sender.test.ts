import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const example = readFileSync(".env.local.example", "utf8");
describe(".env.local.example matches the shared-sender rule (docs/10_DEPLOYMENT_AND_ENV.md mirrors it)", () => {
  it("never recommends the Messaging Service for the shared sender, and says to keep it unset", () => {
    expect(example).not.toMatch(/preferred when available/i);
    expect(example).not.toMatch(/MessagingServiceSid wins/i);
    expect(example).toMatch(/Keep\s*#?\s*TWILIO_MESSAGING_SERVICE_SID UNSET/);
  });
  it("lists the allowlist and the three grace variables, all empty", () => {
    for (const name of [
      "HONE_SMS_STUDIO_ALLOWLIST",
      "HONE_SMS_LEGACY_CONSENT_GRACE_STUDIOS",
      "HONE_SMS_LEGACY_CONSENT_GRACE_STARTED",
      "HONE_SMS_LEGACY_CONSENT_GRACE_UNTIL",
    ]) {
      expect(example).toMatch(new RegExp(`^${name}=$`, "m"));
    }
  });
});
