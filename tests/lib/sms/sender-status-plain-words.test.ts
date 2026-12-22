import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TextingOverviewCard } from "@/components/sms/TextingOverviewCard";
import { PROVIDER_ERROR_CODES } from "@/lib/sms/provider/types";
import { RECOVERY_ROUTE_BY_ERROR_CODE, presentSenderStatus, type SenderTexting } from "@/lib/sms/sender-status";
import { textingOverview } from "@/lib/sms/texting-overview";

const row = (status: string, code: string | null, phone = "+15555550100") =>
  ({
    ok: true,
    sender: {
      studio_id: "s1", status, phone_number: phone, provisioned_at: null, last_test_ok_at: null,
      last_error_code: code, last_error_at: code ? "2026-12-01T00:00:00Z" : null, released_at: null,
      created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z",
    },
  }) as never;

const errored = (code: string, texting: SenderTexting) => presentSenderStatus(row("error", code), "unknown", texting);
const overview = textingOverview({
  country: "CA", sender: { status: "error", phoneNumber: "+15555550100" }, approval: "unknown", carrierReason: null, registrationForm: false,
  shared: { kind: "not_requested" }, route: { kind: "none" }, pause: "not_paused", delivery: "live", switches: { send_confirmation_sms: true },
});

describe("text-message setup problems are explained in words with one next step", () => {
  const codes = Object.keys(RECOVERY_ROUTE_BY_ERROR_CODE);

  it("covers every code the engine can store", () => {
    expect(codes.length).toBe(15);
    for (const code of PROVIDER_ERROR_CODES) expect(codes).toContain(code);
  });

  it.each(codes)("%s: a sentence, one next step and what clients get meanwhile, no code", (code) => {
    for (const texting of ["shared", "none", "paused"] as const) {
      const detail = errored(code, texting).detail;
      expect(detail).not.toContain(code);
      expect(detail).not.toMatch(/_/);
      expect(detail).not.toMatch(/cannot be continued from this screen/);
      expect(detail).toMatch(/Hone support|Hone will review/);
      expect(detail).toMatch(/email reminders still go out as usual/i);
    }
  });

  it("what clients get meanwhile follows the resolved sender, and never claims a shared number it cannot show", () => {
    expect(errored("provider_timeout", "shared").detail).toMatch(/Hone's shared number/);
    expect(errored("provider_timeout", "none").detail).not.toMatch(/shared/);
    expect(errored("provider_timeout", "none").detail).toMatch(/sends no texts/);
    expect(errored("provider_timeout", "paused").detail).not.toMatch(/shared/);
    expect(errored("provider_timeout", "paused").detail).toMatch(/Hone has paused this studio's texts/);
  });

  it.each(codes)("%s: kept on the status as data, never in its words", (code) => {
    const view = errored(code, "shared");
    expect(view.errorCode).toBe(code);
    expect(`${view.headline} ${view.detail}`).not.toContain(code);
  });

  it("the card says setup stopped, with one next step and no code", () => {
    const out = renderToStaticMarkup(createElement(TextingOverviewCard, { overview }) as ReactNode);
    expect(out).toContain("Setup did not finish");
    expect(out).toContain("contact Hone support");
    expect(out).not.toMatch(/Reported reason|provider_|finalize_|lease_/);
    expect(overview.steps).toHaveLength(1);
  });

  it("a carrier's rejection reason is kept on the status", () => {
    const view = presentSenderStatus(row("awaiting_verification", null, "+18445550100"), "rejected", "none", "Carrier code 30499");
    expect(view.errorCode).toBe("Carrier code 30499");
  });
});

describe("the setup page passes the resolved sender to the status", () => {
  it("presentSenderStatus gets the texting value read from the studio's resolved sender", async () => {
    const { readFileSync } = await import("node:fs");
    const page = readFileSync("app/(app)/settings/integrations/text-messaging/page.tsx", "utf8");
    expect(page).toMatch(/presentSenderStatus\(smsRead, reading\.approval, reading\.texting, reading\.reason\)/);
  });
});
