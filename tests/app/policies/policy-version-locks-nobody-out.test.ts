import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { appliesAfterNotice, existingAccountsDay, policyDates } from "@/lib/legal/policy-dates";

// The files that may name a saved policy version: the export's column list, the types, the owner's agreement and the notice. policy-acceptance.ts
// asks the database which version it saves now, never which one an account has.
// The two us-sms-pilot files name the version of the pilot's own agreement (0740), never the version saved with an account.
const MAY_NAME = [
  "app/(app)/settings/integrations/text-messaging/us-sms-pilot-actions.ts",
  "lib/commercial/agreement.ts", "lib/export/resource-registry.ts", "lib/legal/policy-acceptance.ts", "lib/legal/terms-notice-server.ts",
  "lib/sms/us-sms-pilot.ts", "lib/types/database.ts",
];

describe("a new version of the Terms", () => {
  const naming = (words: string) =>
    execFileSync("git", ["grep", "-lE", words, "--", "app", "lib", "middleware.ts"], { encoding: "utf8" }).trim().split("\n").sort();

  it("locks nobody out: no page, sign-in or route names the version saved with an account", () => {
    expect(naming("terms_version|privacy_version")).toEqual(MAY_NAME);
  });

  it("is compared with the version saved for a purchase in one place only, before Stripe is asked", () => {
    expect(naming("from\\(.hone_checkout_consents")).toEqual(["lib/subscriptions/policy-consent.ts"]);
  });

  it("applies to a new account on the publish day and to an existing one 31 days after its own email", () => {
    expect(existingAccountsDay("2027-01-15")).toBe("2027-02-15");
    expect(policyDates("2027-01-15").effective).toBe("January 15, 2027 for new accounts, and the day named in our email for accounts that already existed");
    expect(appliesAfterNotice("2027-01-20")).toBe("February 20, 2027");
    expect(() => appliesAfterNotice("")).toThrow("not a day");
  });
});
