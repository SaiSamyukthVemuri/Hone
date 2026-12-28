import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ClaimHistory, ClaimReview } from "@/components/insurance/claim-review";
import type { ClaimEvent, ClaimStatus } from "@/lib/insurance/claims";

const current = { id: "active", number: 12, version: 2, status: "submitted" as const };
const previous = { ...current, id: "old", version: 1, status: "corrected" as const };
const event: ClaimEvent = {
  id: 1, claim_id: current.id, action: "submitted", status: "submitted", detail: {}, actor_id: "owner",
  source: "manual", created_at: "2026-12-01T17:00:00Z",
};
function review(status: ClaimStatus, events: ClaimEvent[] = [], open = 0, credit = 0, missing: string[] = []) {
  return renderToStaticMarkup(createElement(ClaimReview, {
    claim: { ...current, status, reason: null, missing, split: { open, credit } },
    events,
  }, createElement("button", null, "Existing action")));
}

describe("Claim review", () => {
  it.each([
    ["draft", "Draft"], ["ready", "Ready to submit"], ["pending", "Pending"], ["submitted", "Resubmitted"],
    ["denied", "Denied"], ["rejected", "Rejected"], ["answered", "Paid"], ["closed", "Closed"], ["corrected", "Corrected"],
  ] as const)("preserves %s status and controls", (status, word) => {
    const html = review(status);
    expect(html).toContain('role="status"');
    expect(html).toContain(`>${word}<`);
    expect(html).toContain("Existing action");
    expect(html.includes("Send the claim outside Hone")).toBe(status === "ready");
  });

  it("uses missing details and open balances without inferring payment from a status alone", () => {
    expect(review("draft", [], 0, 0, ["member_id"])).toContain("Missing information");
    expect(review("answered", [], 200)).toContain("Partially paid");
    expect(review("closed", [], 0, 30)).toContain('href="#insurance-payments"');
    expect(review("closed")).not.toContain('href="#insurance-payments"');
  });

  it("distinguishes test activity on this version from a simulation on an older claim", () => {
    const simulated = { ...event, source: "simulated" as const };
    expect(review("submitted", [event, simulated])).toContain("Includes test activity");
    expect(review("submitted", [{ ...simulated, claim_id: previous.id }])).not.toContain("Includes test activity");
  });
});

describe("Claim history", () => {
  const props = { current, team: new Map([["owner", "Alex"]]), when: () => "Dec 1, noon", versions: [previous, current] };
  it("retains reasons, test labels, version and reversals when showing older entries", () => {
    const events = [
      { ...event, id: 6, action: "payment_reversed", source: "simulated" as const },
      ...[5, 4, 3, 2].map((id) => ({ ...event, id })),
      { ...event, action: "denied", detail: { reason: "Referral missing" }, claim_id: previous.id },
    ];
    const html = renderToStaticMarkup(createElement(ClaimHistory, { ...props, events }));
    expect(html).toContain("Payment taken back");
    expect(html).toContain(">Test<");
    expect(html).toContain("Alex");
    expect(html).toContain("Dec 1, noon");
    expect(html).toContain("Version 1");
    expect(html).toContain("Version 2");
    expect(html.indexOf("Show more")).toBeGreaterThan(html.indexOf("Payment taken back"));
    expect(html.indexOf("Referral missing")).toBeGreaterThan(html.indexOf("Show more"));
    expect(html).toContain('href="/insurance/claims/old"');
    expect(html).not.toContain('href="/insurance/claims/active"');
  });

  it("omits empty history and the duplicate link to the corrected version", () => {
    expect(renderToStaticMarkup(createElement(ClaimHistory, { ...props, current: previous, events: [] }))).toBe("");
    const html = renderToStaticMarkup(createElement(ClaimHistory, { ...props, events: [{ ...event, action: "internal_event" }] }));
    expect(html).not.toContain("Show more");
    expect(html).not.toContain("internal_event");
    expect(html).toContain("Claim updated");
  });
});
