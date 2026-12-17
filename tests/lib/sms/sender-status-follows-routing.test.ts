import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { presentSenderStatus, sharedSenderTexting, type SenderTexting } from "@/lib/sms/sender-status";

// SUP-05 follow-up: the card said texts go from Hone's shared number whatever the routing. On main every text leaves
// through the environment sender (lib/sms/twilio.ts), so that holds only while that sender is configured. On the
// texting chain the resolved sender decides it (shared, none or paused). The wording now follows a SenderTexting value
// the page computes from the real routing, and never claims a shared number it cannot show.
const row = (status: string, code: string | null = null) =>
  ({
    ok: true,
    sender: {
      studio_id: "s1", status, phone_number: status === "released" ? "+15555550100" : null, provisioned_at: null,
      last_test_ok_at: null, last_error_code: code, last_error_at: null, released_at: null,
      created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z",
    },
  }) as never;

const detail = (status: string, texting: SenderTexting) =>
  presentSenderStatus(row(status, status === "error" ? "provider_timeout" : null), texting).detail;

describe("what the card says clients get follows the resolved sender", () => {
  it.each(["error", "off", "released"])("%s, shared: names the shared number", (status) => {
    expect(detail(status, "shared")).toMatch(/Hone's shared (number|sender)/);
  });

  it.each(["error", "off", "released"])("%s, none: says no texts go out and email still does", (status) => {
    const d = detail(status, "none");
    expect(d).not.toMatch(/shared/);
    expect(d).toMatch(/sends no texts/);
    expect(d).toMatch(/email reminders still go out/i);
  });

  it.each(["error", "off", "released"])("%s, paused: says Hone paused the texts", (status) => {
    const d = detail(status, "paused");
    expect(d).not.toMatch(/shared/);
    expect(d).toMatch(/Hone has paused this studio's texts/);
  });

  it("an unread sender makes no claim either way", () => {
    expect(presentSenderStatus({ ok: false }, "shared").detail).not.toMatch(/shared/);
  });
});

describe("main's routing: the environment sender", () => {
  const full = { TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t", TWILIO_FROM_NUMBER: "+15555550100" };
  it("is shared when the provider and a From or messaging service are configured", () => {
    expect(sharedSenderTexting(full)).toBe("shared");
    expect(sharedSenderTexting({ ...full, TWILIO_FROM_NUMBER: undefined, TWILIO_MESSAGING_SERVICE_SID: "MG1" })).toBe("shared");
  });
  it("is none when sending could not start, matching sendSmsSafely's own checks", () => {
    expect(sharedSenderTexting({ ...full, TWILIO_AUTH_TOKEN: undefined })).toBe("none");
    expect(sharedSenderTexting({ ...full, TWILIO_FROM_NUMBER: undefined })).toBe("none");
    expect(sharedSenderTexting({})).toBe("none");
  });
  it("the setup page passes the resolved value to the card", () => {
    const page = readFileSync(join(process.cwd(), "app/(app)/settings/integrations/text-messaging/page.tsx"), "utf8");
    expect(page).toMatch(/presentSenderStatus\(smsRead, sharedSenderTexting\(\)\)/);
  });
});
