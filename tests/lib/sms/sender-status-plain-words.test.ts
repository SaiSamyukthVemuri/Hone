import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PROVIDER_ERROR_CODES } from "@/lib/sms/provider/types";
import { RECOVERY_ROUTE_BY_ERROR_CODE, presentSenderStatus } from "@/lib/sms/sender-status";

const errored = (code: string) =>
  presentSenderStatus({
    ok: true,
    sender: {
      studio_id: "s1", status: "error", phone_number: "+15555550100", provisioned_at: null, last_test_ok_at: null,
      last_error_code: code, last_error_at: "2026-12-01T00:00:00Z", released_at: null,
      created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z",
    } as never,
  }, "shared");

describe("text-message sender problems are explained in words with a next step (SUP-05)", () => {
  const codes = Object.keys(RECOVERY_ROUTE_BY_ERROR_CODE);

  it("covers every code the engine can store", () => {
    expect(codes.length).toBe(15);
    for (const code of PROVIDER_ERROR_CODES) expect(codes).toContain(code);
  });

  it.each(Object.keys(RECOVERY_ROUTE_BY_ERROR_CODE))("%s: a sentence, one next step and what clients get meanwhile, no code", (code) => {
    const view = errored(code);
    expect(view.detail).not.toContain(code);
    expect(view.detail).not.toMatch(/_/);
    expect(view.detail).not.toMatch(/cannot be continued from this screen/);
    expect(view.detail).toMatch(/Hone support|Hone will review/);
    expect(view.detail).toMatch(/shared number/);
    expect(view.detail).toMatch(/email reminders still go out as usual/i);
  });

  it("the card no longer prints the raw provider code", () => {
    const card = readFileSync(join(process.cwd(), "app/(app)/settings/integrations/SmsSenderStatusCard.tsx"), "utf8");
    expect(card).not.toMatch(/Reported reason/);
    expect(card).not.toMatch(/<code[^>]*>\{view\.errorCode\}/);
  });
});
