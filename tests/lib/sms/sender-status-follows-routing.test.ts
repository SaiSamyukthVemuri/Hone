import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { presentSenderStatus, type SenderTexting } from "@/lib/sms/sender-status";
import { textingOverview, type TextingFacts } from "@/lib/sms/texting-overview";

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

describe("what the status says clients get follows the resolved sender", () => {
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
  const SHARED = "+14165550100";
  const errored: TextingFacts = {
    country: "CA", sender: { status: "error", phoneNumber: null }, approval: "unknown", carrierReason: null, registrationForm: false,
    shared: { kind: "approved" }, route: { kind: "shared", phone: SHARED }, pause: "not_paused", delivery: "live", switches: { send_confirmation_sms: true },
  };
  it("the overview card names the shared number only when the send path resolves it", () => {
    expect(textingOverview(errored)).toMatchObject({ delivers: true, sendingFrom: { kind: "shared", phone: SHARED } });
    expect(textingOverview({ ...errored, route: { kind: "none" } })).toMatchObject({ state: "setup_stopped", delivers: false, sendingFrom: null });
    expect(textingOverview({ ...errored, pause: "paused" })).toMatchObject({ state: "paused", delivers: false, sendingFrom: null });
    expect(textingOverview({ ...errored, route: { kind: "unreadable" } })).toMatchObject({ state: "unavailable", delivers: false, sendingFrom: null });
  });

  it("the setup page passes reading.texting to the status", () => {
    const page = readFileSync(join(process.cwd(), "app/(app)/settings/integrations/text-messaging/page.tsx"), "utf8");
    expect(page).toMatch(/presentSenderStatus\([^)]*reading\.texting[^)]*\)/);
  });
});
