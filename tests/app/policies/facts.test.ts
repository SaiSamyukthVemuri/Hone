import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/font/local", () => ({ default: () => ({ className: "", variable: "", style: { fontFamily: "x" } }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/privacy" }));
import OldPrivacy from "@/app/privacy/2026-11-22/page";
import { POLICY_CORRECTED_ON } from "@/lib/legal/policy-dates";
import CorrectedPrivacy from "@/app/privacy/2026-11-22-corrected/page";
import Privacy from "@/app/privacy/page";
import OldTerms from "@/app/terms/2026-11-22/page";
import CorrectedTerms from "@/app/terms/2026-11-22-corrected/page";
import Terms from "@/app/terms/page";
import { CONSENT_DAYS } from "@/lib/tracking-consent/choice";
import { NO_TIMES_WORK_NOTICE } from "@/lib/waitlist/decline-copy";

const words = (page: unknown) => renderToStaticMarkup(createElement(page as never))
  .replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/[‘’]/g, "'").replace(/\s+/g, " ").replace(/ ([.,)])/g, "$1");
const PRIVACY = words(Privacy);
const TERMS = words(Terms);

describe("the public policy names what Hone does", () => {
  it.each(["Supabase", "Vercel", "Resend", "Twilio", "Stripe", "Google", "PostHog", "Sentry", "Upstash"])("both pages name %s", (name) => {
    const list = TERMS.slice(TERMS.indexOf("7.4 Sub-processors"), TERMS.indexOf("7.5 Data subject"));
    expect(PRIVACY).toContain(name);
    expect(list).toContain(name);
  });

  it("asks before analytics and remembers the answer for six months", () => {
    expect(PRIVACY).toContain("It stays off until you accept it");
    expect(PRIVACY).toContain("kept for six months");
    expect(CONSENT_DAYS).toBe(180);
  });

  it("promises no end date for backups, on the policy and on the decline page", () => {
    const line = "copies can remain in backups. We do not state a period for backups here yet.";
    expect(PRIVACY).toContain(line);
    expect(NO_TIMES_WORK_NOTICE).toContain(line);
  });

  it.each([["the new version", PRIVACY], ["the corrected version", words(CorrectedPrivacy)]])("%s says which payment details and money records Hone keeps, and does not count what ends by itself", (_name, policy) => {
    expect(policy).toContain("for each saved client card its brand, last four digits and expiry date");
    expect(policy).toContain("Money records that you enter in Hone: your prices, payments that you record yourself, for example cash or e-transfer, your expenses and the receipts that you upload");
    expect(policy).toContain("A few short-lived items are erased automatically. Among them are");
    expect(policy).not.toMatch(/not stored by Hone|Two short-lived/);
  });

  it("no longer says what is not so", () => {
    expect(PRIVACY + TERMS).not.toMatch(/not stored by Hone|Two short-lived|Anthropic|passwords are hashed|aggregate, anonymized|and delete it afterwards|TikTok/);
  });

  it("the corrected version says nothing that came with a later release", () => {
    expect(words(CorrectedPrivacy) + words(CorrectedTerms)).not.toMatch(/Turnstile|Persona\b|support tool|platform fee|monthly plan/i);
  });

  it("keeps the version of November 22, 2026 and the corrected one readable", () => {
    for (const old of [words(OldPrivacy), words(OldTerms)]) expect(old).toMatch(/Last updated:? November 22, 2026/);
    for (const old of [words(CorrectedPrivacy), words(CorrectedTerms)]) expect(old).toContain(POLICY_CORRECTED_ON);
    expect(words(CorrectedPrivacy)).toContain("We corrected this policy on");
    expect(words(CorrectedTerms)).toContain("We corrected facts in these Terms on");
  });
});
