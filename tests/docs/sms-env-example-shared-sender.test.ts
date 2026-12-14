import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const example = readFileSync(".env.local.example", "utf8");
const deployment = readFileSync("docs/10_DEPLOYMENT_AND_ENV.md", "utf8");
describe(".env.local.example matches the shared-sender rule (docs/10_DEPLOYMENT_AND_ENV.md mirrors it)", () => {
  it("requires a shared From and verifies that the optional service owns that sender", () => {
    expect(example).not.toMatch(/TWILIO_MESSAGING_SERVICE_SID UNSET/);
    expect(example).toMatch(/from TWILIO_FROM_NUMBER \(E\.164\)\. When TWILIO_MESSAGING_SERVICE_SID is set,\s*#\s*that exact number must belong to its sender pool/i);
    expect(deployment).toMatch(/The shared sender requires `TWILIO_FROM_NUMBER`/);
    expect(deployment).toMatch(/verify that the same number is in that service's Sender Pool before deployment/);
    expect(example).toMatch(/Unset, empty or malformed means nobody\s*#\s*\(fails closed\); production requires it/);
    expect(example).not.toMatch(/HONE_SMS_STUDIO_ALLOWLIST is optional/);
    expect(example).toMatch(/^HONE_SMS_SHARED_SENDER_COUNTRIES=$/m);
  });
  it("lists the allowlist, empty, and no grace variable (option A removed the grace window)", () => {
    expect(example).toMatch(/^HONE_SMS_STUDIO_ALLOWLIST=$/m);
    expect(example).not.toMatch(/HONE_SMS_LEGACY_CONSENT_GRACE/);
  });

});
