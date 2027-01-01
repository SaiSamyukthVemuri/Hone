import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const matches = (pattern: string) => {
  try {
    return execFileSync("git", ["grep", "-lE", pattern, "--", "app", "lib", "components", "next.config.ts", "vercel.json", "middleware.ts"], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
  } catch (error) {
    if ((error as { status?: number }).status === 1) return [];
    throw error;
  }
};

describe("nothing in the product can stand in for the carrier, for Hone's review or for a delivered text", () => {
  it("no product file reads the test site's flag or carries its simulator", () => {
    expect(matches("KAPPA_OWNER_ACCEPTANCE|kappa-simulation|kappa-carrier-review|syntheticSharedSender|simulatedSend|simulateTexts|syntheticMobileVerificationProvider|kappa-real-form|KappaRealForm|KAPPA_FORM_")).toEqual([]);
  });
  it("control: the search does find product files", () => {
    expect(matches("export async function sendSmsSafely")).toEqual(["lib/sms/twilio.ts"]);
  });
});
