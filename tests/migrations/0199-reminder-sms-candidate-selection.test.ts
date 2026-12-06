import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");

describe("0199: the send path still re-reads consent", () => {
  it("the client gates are a SNAPSHOT, not authority — the gate still re-reads", () => {
    const send = readFileSync(
      path.join(ROOT, "lib/sms/send-appointment.ts"),
      "utf8",
    ).replace(/\/\/.*$/gm, " ");
    expect(send).toContain("passesConsentGate({");
    expect(send).toMatch(/sms_opted_out_at/);
    expect(send).toMatch(/sms_consent_at/);
  });
});

describe("0199: the complement contract is parked until its consumer lands", () => {
  it("its CONSUMER has not landed yet — the route contract arrives with #716", () => {
    const route = readFileSync(
      path.join(ROOT, "app/api/cron/appointment-reminders/route.ts"),
      "utf8",
    ).replace(/\/\/.*$/gm, " ");
    expect(
      route.includes("unroutableStudiosWithCandidates"),
      "#716's cron route has landed. RESTORE the two parked assertions in the " +
        "comment above, in place of this one — 0199's complement contract is " +
        "unenforced until you do.",
    ).toBe(false);
  });
});
