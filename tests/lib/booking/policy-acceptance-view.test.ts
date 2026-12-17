import { describe, expect, it } from "vitest";
import { bookingPolicyAcceptanceView, feeTermsLines } from "@/lib/booking/policy-acceptance-view";

describe("the fee terms an owner sees on a booking policy record", () => {
  it("reads tiered late-cancellation rules and a fixed no-show fee in the recorded currency", () => {
    expect(feeTermsLines({
      currency: "cad",
      late_cancel: {
        source: "cancellation_fee_rules", enabled: true, notice_hours: 48,
        notice_mode: "percent", notice_value: 5000, same_day_mode: "fixed", same_day_value: 7500,
      },
      no_show: { source: "studio_setting", enabled: true, mode: "fixed", cents: 10000, percent_bp: null },
    })).toEqual([
      "Cancelled with less than 48 hours' notice: 50% of the service price",
      "Cancelled the same day: $75.00 CAD",
      "No-show fee: $100.00 CAD",
    ]);
  });

  it("keeps tier amounts that did not match the accepted wording, but never presents them as the terms in force", () => {
    const lines = feeTermsLines({
      currency: "usd",
      late_cancel: {
        source: "cancellation_fee_rules", enabled: true, notice_hours: 24, rules_match_policy: false,
        notice_mode: "fixed", notice_value: 2500, same_day_mode: "fixed", same_day_value: 5000,
      },
      no_show: { source: "studio_setting", enabled: false, mode: "fixed", cents: null, percent_bp: null },
    });
    expect(lines[0]).toMatch(/did not match the accepted policy/);
    expect(lines.slice(1, 3)).toEqual([
      "Not in force: cancelled with less than 24 hours' notice: $25.00 USD",
      "Not in force: cancelled the same day: $50.00 USD",
    ]);
  });

  it("keeps a legacy late-cancellation setting without fee rules, but never presents it as a fee in force", () => {
    expect(feeTermsLines({
      currency: null,
      late_cancel: { source: "studio_setting", enabled: true, in_force: false, mode: "percent", cents: null, percent_bp: 2500 },
      no_show: { source: "studio_setting", enabled: false, mode: "fixed", cents: 5000, percent_bp: null },
    })).toEqual([
      "Late cancellation fee: no cancellation fee rules were set up, so no late cancellation fee could be charged.",
      "Not in force: the earlier studio setting of 25% of the service price",
      "No-show fee: off",
    ]);
  });

  it("treats a legacy late-cancellation setting as not in force even when the record does not say so", () => {
    expect(feeTermsLines({
      currency: "cad",
      late_cancel: { source: "studio_setting", enabled: true, mode: "fixed", cents: 4000, percent_bp: null },
    })).toEqual([
      "Late cancellation fee: no cancellation fee rules were set up, so no late cancellation fee could be charged.",
      "Not in force: the earlier studio setting of $40.00 CAD",
    ]);
  });

  it("says a legacy late-cancellation setting that was off is off", () => {
    expect(feeTermsLines({
      currency: null,
      late_cancel: { source: "studio_setting", enabled: false, in_force: false, mode: "fixed", cents: 4000, percent_bp: null },
    })).toEqual(["Late cancellation fee: off"]);
  });

  it("never invents terms from a malformed record", () => {
    expect(feeTermsLines(null)).toEqual(["Fee terms were not recorded."]);
    expect(feeTermsLines({ late_cancel: { enabled: true, mode: "fixed", cents: "12" } })).toEqual([
      "Late cancellation fee: amount not set",
    ]);
  });

  it("shows device evidence only as present or absent", () => {
    const row = {
      accepted_at: "2026-12-17T10:00:00Z", policy_version: "2026-12-01T00:00:00Z",
      cancellation_policy_text: "Synthetic cancellation wording.", no_show_policy_text: "",
      policy_sha256: "b".repeat(64), fee_terms: {}, typed_name: null, ip_hash: null, user_agent_hash: "c".repeat(64),
    };
    const view = bookingPolicyAcceptanceView(row);
    expect(view).toMatchObject({ deviceEvidence: true, typedName: null, cancellationText: "Synthetic cancellation wording." });
    expect(JSON.stringify(view)).not.toContain("c".repeat(64));
    expect(bookingPolicyAcceptanceView({ ...row, user_agent_hash: null }).deviceEvidence).toBe(false);
  });
});
