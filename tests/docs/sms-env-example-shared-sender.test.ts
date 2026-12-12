import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const example = readFileSync(".env.local.example", "utf8");
describe(".env.local.example matches the shared-sender rule (docs/10_DEPLOYMENT_AND_ENV.md mirrors it)", () => {
  it("never recommends the Messaging Service for the shared sender, and says to keep it unset", () => {
    expect(example).not.toMatch(/preferred when available/i);
    expect(example).not.toMatch(/MessagingServiceSid wins/i);
    expect(example).toMatch(/Keep\s*#?\s*TWILIO_MESSAGING_SERVICE_SID UNSET/);
  });
  it("lists the allowlist, empty, and no grace variable (option A removed the grace window)", () => {
    expect(example).toMatch(/^HONE_SMS_STUDIO_ALLOWLIST=$/m);
    expect(example).not.toMatch(/HONE_SMS_LEGACY_CONSENT_GRACE/);
  });

});
