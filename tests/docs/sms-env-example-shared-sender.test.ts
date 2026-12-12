import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const example = readFileSync(".env.local.example", "utf8");
describe(".env.local.example matches the shared-sender rule (docs/10_DEPLOYMENT_AND_ENV.md mirrors it)", () => {
  it("no variable but the allowlist turns the shared sender off, and the allowlist fails closed (HON-93, 12 Dec)", () => {
    expect(example).not.toMatch(/shared sender is off/i);
    expect(example).not.toMatch(/TWILIO_MESSAGING_SERVICE_SID UNSET/);
    expect(example).toMatch(/through TWILIO_MESSAGING_SERVICE_SID when it is set \(no From\)/);
    expect(example).toMatch(/Unset, empty or malformed means nobody\s*#\s*\(fails closed\); production requires it/);
    expect(example).not.toMatch(/HONE_SMS_STUDIO_ALLOWLIST is optional/);
    expect(example).toMatch(/^HONE_SMS_SHARED_SENDER_COUNTRIES=$/m);
  });
  it("lists the allowlist, empty, and no grace variable (option A removed the grace window)", () => {
    expect(example).toMatch(/^HONE_SMS_STUDIO_ALLOWLIST=$/m);
    expect(example).not.toMatch(/HONE_SMS_LEGACY_CONSENT_GRACE/);
  });

});
