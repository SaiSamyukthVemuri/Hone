import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/font/local", () => ({ default: () => ({ className: "", variable: "", style: { fontFamily: "x" } }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/terms" }));
import PrivacyPolicyPage from "@/app/privacy/page";
import TermsOfServicePage from "@/app/terms/page";
import { existingAccountsDay, POLICY_PUBLISHED_ON, policyDates } from "@/lib/legal/policy-dates";
import { SMS_TERMS_UPDATED } from "@/lib/sms/setup-consent";

const text = (page: () => React.ReactNode) =>
  renderToStaticMarkup(createElement(page as never))
    .replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/[‘’]/g, "'").replace(/\s+/g, " ").replace(/ ([.,)])/g, "$1");
const TERMS = text(TermsOfServicePage);
const PRIVACY = text(PrivacyPolicyPage);

describe("the texting release changes what the pages say about texts, and nothing about paying Hone", () => {
  it("names who sends and from which number", () => {
    expect(TERMS).toContain("from the studio's own approved number, or from Hone's shared notification number for a Canadian studio Hone has approved for it");
    expect(PRIVACY).toContain("A studio in the US texts only from its own verified toll-free number, which Hone operates for it.");
    expect(PRIVACY).toContain("Twilio may use its identity partner, Persona, to check the studio owner's identity.");
  });

  it("says what is kept about a STOP and about a consent", () => {
    for (const heading of ["Text-message opt-outs.", "Choosing texts or email for a waitlist.", "Text-message consent."]) expect(PRIVACY).toContain(heading);
    expect(PRIVACY).toContain("on or after " + SMS_TERMS_UPDATED + ", we keep a record of your agreement for that studio");
  });

  it("gives joining a studio as the only way to agree earlier, because nothing can be bought here", () => {
    expect(TERMS).toContain("If you agree to this version earlier, because you join a studio, it covers only that membership. It does not change your other agreements with us.");
    expect(PRIVACY).toContain("If you agree to this version earlier, because you join a studio, it covers only the information we collect from then on for that membership.");
    for (const page of [TERMS, PRIVACY]) expect(page).not.toMatch(/new subscription|you buy/i);
  });

  it("starts no subscription, no fee and no tax", () => {
    expect(TERMS).toContain("no automated Hone subscription billing system at this time");
    expect(TERMS).not.toMatch(/Transaction fee on card payments|0\.5%|subscribe to a monthly plan|Settings, Subscription/);
    expect(PRIVACY).not.toMatch(/sign up for a Hone plan|calculates any tax/);
  });
});

describe("the publish day", () => {
  it("is the day on both pages and the texting pages, and existing accounts get 31 days", () => {
    const { published, existingAccountsFrom } = policyDates();
    expect(SMS_TERMS_UPDATED).toBe(policyDates(POLICY_PUBLISHED_ON).published);
    for (const page of [TERMS, PRIVACY]) {
      expect(page).toContain("Effective date: " + published + " (" + existingAccountsFrom + " for accounts that already existed) · Last updated: " + published);
      expect(page).toContain("to you from " + existingAccountsFrom + ". Using Hone before then does not change this. Until then, the version dated November 22, 2026 applies to you.");
    }
    expect(existingAccountsDay("2026-12-24")).toBe("2027-01-24");
  });

  it("cannot be left out of a production build", () => {
    for (const bad of ["PUBLISH-DATE", "", "2027-02-31"]) expect(() => policyDates(bad, "production"), bad).toThrow("Set POLICY_PUBLISHED_ON");
    for (const p of ["app/terms/page.tsx", "app/privacy/page.tsx"]) expect(readFileSync(p, "utf8"), p).toContain('export const dynamic = "error";');
  });
});
