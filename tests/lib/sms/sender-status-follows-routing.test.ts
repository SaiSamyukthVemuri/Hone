import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { presentSenderStatus, type SenderTexting } from "@/lib/sms/sender-status";

// SUP-05 follow-up: the card's wording follows the resolved sender (shared, none or paused), which the page reads from
// reading.texting, and never claims a shared number it cannot show.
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
  presentSenderStatus(row(status, status === "error" ? "provider_timeout" : null), "unknown", texting).detail;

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
    expect(presentSenderStatus({ ok: false }, "unknown", "shared").detail).not.toMatch(/shared/);
  });
});

describe("the chain's routing: the resolved sender", () => {
  it("the setup page passes reading.texting to the card", () => {
    const page = readFileSync(join(process.cwd(), "app/(app)/settings/integrations/text-messaging/page.tsx"), "utf8");
    expect(page).toMatch(/presentSenderStatus\([^)]*reading\.texting[^)]*\)/);
  });
});
