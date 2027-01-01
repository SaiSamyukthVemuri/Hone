import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildPolicySnapshot } from "@/lib/booking/policy-acknowledgement";
import { finishPolicyHash, firstVisitFinishHref } from "@/lib/booking/finish-policy-hash";

// Kappa C3: under split signing (intake next) the client accepts the policy on the booking step, then books on the
// finish page. 0508's confirm_public_booking_hold_with_policy refuses a null or stale hash with policy_changed, so the
// start-time hash must travel to the finish page. It is never recomputed there: a recomputed hash always matches the
// current wording and would record acceptance of text the client never saw.
const shown = buildPolicySnapshot({ cancellationPolicyText: "Cancel 24h ahead.", noShowPolicyText: "No-shows pay." }).policySnapshotHash;
const changed = buildPolicySnapshot({ cancellationPolicyText: "Cancel 48h ahead.", noShowPolicyText: "No-shows pay." }).policySnapshotHash;

describe("first visit split signing carries the start-time policy hash", () => {
  it("the intake-next redirect carries the hash the client accepted", () => {
    expect(firstVisitFinishHref("studio-a", "hold-1", shown)).toBe(`/book/studio-a/visit/finish?hold=hold-1&policy=${shown}`);
    expect(firstVisitFinishHref("studio-a", "hold-1", null)).toBe("/book/studio-a/visit/finish?hold=hold-1");
  });

  it("a scoped first visit at a policy studio books with the carried start-time hash", () => {
    expect(finishPolicyHash({ scoped: true, policy: "Cancel 24h ahead.", currentHash: changed, carriedHash: shown })).toBe(shown);
  });

  it("the scoped path never substitutes the current hash, so a policy changed mid-flow is refused by 0508", () => {
    expect(finishPolicyHash({ scoped: true, policy: "Cancel 48h ahead.", currentHash: changed, carriedHash: shown })).not.toBe(changed);
    expect(finishPolicyHash({ scoped: true, policy: "Cancel 48h ahead.", currentHash: changed, carriedHash: null })).toBeNull();
  });

  it("a malformed carried value is dropped, not forwarded", () => {
    for (const bad of ["", "abc", shown.toUpperCase(), `${shown}0`, `${shown}&x=1`]) {
      expect(finishPolicyHash({ scoped: true, policy: "p", currentHash: changed, carriedHash: bad })).toBeNull();
    }
  });

  it("the non-split finish page keeps sending the hash of the policy it shows", () => {
    expect(finishPolicyHash({ scoped: false, policy: "Cancel 24h ahead.", currentHash: shown, carriedHash: changed })).toBe(shown);
    expect(finishPolicyHash({ scoped: false, policy: null, currentHash: shown, carriedHash: null })).toBeNull();
  });

  it("the booking step and the finish page use these helpers", () => {
    const booking = readFileSync("app/book/[slug]/FirstVisitBooking.tsx", "utf8");
    expect(booking).toMatch(/router\.push\(firstVisitFinishHref\(slug, started\.holdId, askPolicy && policyOk \? setup\.policyHash \?\? null : null\)\)/);
    const page = readFileSync("app/book/[slug]/visit/finish/page.tsx", "utf8");
    expect(page).toMatch(/policyHash=\{finishPolicyHash\(\{ scoped, policy: policy \|\| null, currentHash: policyHash, carriedHash: carriedPolicyHash \}\)\}/);
  });
});
