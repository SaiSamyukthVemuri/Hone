import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = readFileSync(
  join(process.cwd(), "lib/billing/session-payment-eligibility.ts"),
  "utf8",
);

describe("T8/T9 (SOURCE CONTRACT) — the payment gate is status-keyed, with no end-time check", () => {
  it("T8 — admits the appointment ONLY when its status is 'completed'", () => {
    expect(SRC).toMatch(/appointmentSummary\.status !== "completed"/);
  });

  it("T9 — anything other than completed is refused, and the reason names the status", () => {
    expect(SRC).toMatch(
      /Appointment is not completed \(current status: \$\{appointmentSummary\.status/,
    );
  });

  it("consults NO appointment end time — which is why B6 needed no payment change", () => {
    const gate = SRC.slice(
      SRC.indexOf("if (!appointmentSummary.id)"),
      SRC.indexOf("// 2)"),
    );
    expect(gate).not.toMatch(/ends_at|endsAt/);
  });

  it("B6 introduced no payment-runtime change at all", () => {
    const MIGRATION = readFileSync(
      join(
        process.cwd(),
        "supabase/migrations/0175_appointment_transition_integrity.sql",
      ),
      "utf8",
    )
      .split("\n")
      .map((l) => l.replace(/--.*$/, ""))
      .join("\n");
    for (const fn of [
      "claim_session_payment_charge_attempt",
      "claim_manual_fee_charge_attempt",
      "create_or_claim_charge_attempt",
      "appointment_payments",
    ]) {
      expect(MIGRATION, `0175 must not touch ${fn}`).not.toContain(fn);
    }
  });
});
