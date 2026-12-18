import { describe, expect, it } from "vitest";
import { tollFreeVerificationOpen } from "@/lib/sms/toll-free-verification-open";

describe("the toll-free verification form opens whenever the owner may submit", () => {
  it("an active number whose verification was never filed, or was returned to draft, shows the form", () => {
    expect(tollFreeVerificationOpen("active", "not_filed")).toBe(true);
  });
  it.each(["not_filed", "rejected", "needs_changes", "pending"] as const)("an active number with approval %s shows the form", (approval) => {
    expect(tollFreeVerificationOpen("active", approval)).toBe(true);
  });
  it("a number awaiting verification shows the form whatever the approval reads", () => {
    expect(tollFreeVerificationOpen("awaiting_verification", "unknown")).toBe(true);
  });
  it.each(["approved", "suspended", "paused", "unknown"] as const)("an active number with approval %s hides it", (approval) => {
    expect(tollFreeVerificationOpen("active", approval)).toBe(false);
  });
  it("a released or provisioning number never shows it", () => {
    expect(tollFreeVerificationOpen("released", "not_filed")).toBe(false);
    expect(tollFreeVerificationOpen("provisioning", "rejected")).toBe(false);
  });
});
