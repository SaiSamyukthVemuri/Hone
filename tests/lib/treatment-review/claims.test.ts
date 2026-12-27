import { describe, expect, it } from "vitest";
import { demoClaim, reviewClaim, type ClaimReviewInput } from "@/lib/treatment-review/claims";

const clean: ClaimReviewInput = {
  ...demoClaim, missing: [],
  snapshot: { ...demoClaim.snapshot, approval: { starts_on: demoClaim.service_on, ends_on: demoClaim.service_on } },
};

describe("owner claim review", () => {
  it("keeps missing items in server order and checks the authorization against the visit", () => {
    const review = reviewClaim(demoClaim);
    expect(review.findings.map(f => f.field)).toEqual(["diagnosis", "codes", "approval"]);
    expect(review.summary).toBe("2026-12-21 · 45 min · 2 areas recorded");
  });

  it("accepts inclusive dates without declaring eligibility", () => {
    expect(reviewClaim(clean)).toMatchObject({ findings: [], heading: "Review the original claim" });
  });

  it.each(["2026-02-30", "2026-12-22", "bad"])("flags invalid or future approval start %s", starts_on => {
    const snapshot = { ...clean.snapshot, approval: { starts_on, ends_on: null } };
    expect(reviewClaim({ ...clean, snapshot }).findings.map(f => f.field)).toEqual(["approval"]);
  });

  it("never reports unfinished chart details or echoes unrecognized server values", () => {
    const snapshot = { chart: { done: false, minutes: 1234, areas: ["private"] }, approval: null };
    const result = reviewClaim({ ...clean, snapshot, missing: ["chart", "chart", "secret", "__proto__"] });
    expect(result.findings.map(f => f.field)).toEqual(["chart", "missing", "missing"]);
    expect(JSON.stringify(result)).not.toMatch(/1234|private|secret|__proto__/);
  });

  it("does not expose a reason or identify a procedure in denial guidance", () => {
    const review = reviewClaim({ ...clean, status: "denied", reason: "private response" });
    expect(review.findings[0].action).toContain("appeal deadline");
    expect(JSON.stringify(review)).not.toContain("private response");
    expect(reviewClaim({ ...clean, status: "rejected", reason: "  " }).findings[0].action).toContain("Obtain");
  });

  it.each(["submitted", "answered", "pending", "corrected", "closed"] as const)("suppresses draft tasks on %s", status => {
    expect(reviewClaim({ ...demoClaim, status }).findings).toEqual([]);
  });

  it("identifies missing duration and invalid service dates without substituting today's date", () => {
    const snapshot = { chart: { done: true, minutes: null, areas: null }, approval: null };
    const review = reviewClaim({ ...clean, snapshot, service_on: "2026-02-29" });
    expect(review.summary).toContain("Duration unavailable");
    expect(review.findings.map(f => f.field)).toEqual(["service_on"]);
  });
});
