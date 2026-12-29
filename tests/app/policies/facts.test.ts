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

  it("says which backups exist and how far back they reach, and does not count photo files among them", () => {
    for (const page of [PRIVACY, words(CorrectedPrivacy)]) {
      expect(page).toContain("They reach back 7 days. They hold the records in the database, not photo files.");
      expect(page).toContain("We may also make our own copies of the database, for example before larger work. Such a copy can be kept on a computer of our team and can contain the same information as the database.");
      expect(page).toMatch(/copies can remain in Supabase.s backups for up to 7 days, and in a copy that we made ourselves until we delete it by hand\./);
      expect(page).not.toMatch(/do not state a period for backups|no other cop(y|ies)/i);
    }
    for (const page of [TERMS, words(CorrectedTerms)]) expect(page).toMatch(/Section 5 of our Privacy Policy says which backups we keep\./);
    expect(NO_TIMES_WORK_NOTICE).toContain("copies can remain in backups. We do not state a period for backups here yet.");
  });

  it.each([["the new version", PRIVACY], ["the corrected version", words(CorrectedPrivacy)]])("%s says which payment details and money records Hone keeps, and does not count what ends by itself", (_name, policy) => {
    expect(policy).toContain("for each saved client card its brand, last four digits and expiry date");
    expect(policy).toContain("Money records that you enter in Hone: your prices, payments that you record yourself, for example cash or e-transfer, your expenses and the receipts that you upload");
    expect(policy).toContain("A few short-lived items are erased automatically. Among them are");
    expect(policy).not.toMatch(/not stored by Hone|Two short-lived/);
  });

  it("names Google for the email that people send to Hone, on both pages", () => {
    for (const page of [PRIVACY, TERMS, words(CorrectedPrivacy), words(CorrectedTerms)]) expect(page).toContain("and the email that people send to our own hone.care addresses)");
  });

  it.each([["the new version", PRIVACY, "Our support tool cannot open them. "], ["the corrected version", words(CorrectedPrivacy), ""]])("%s promises no rule for when our staff open client records, and says who can reach them", (_name, policy, tool) => {
    expect(policy).toContain("Client and clinical records. " + tool + "The people who run Hone's database can technically reach the records in it, and the product does not keep a record of that access yet.");
    expect(policy).not.toMatch(/our rule|open these only|permission for a support request|Open client or clinical records|Section 4 says when/i);
  });

  it("the corrected Terms keep the promise of section 7.2; only the new Terms have the other wording", () => {
    expect(words(CorrectedTerms)).toContain("7.2 Confidentiality Our personnel who access Client Data are bound by confidentiality obligations. 7.3 Security");
    expect(words(CorrectedTerms)).not.toContain("We treat Client Data as confidential");
    expect(TERMS).toContain("7.2 Confidentiality We treat Client Data as confidential. We give access to it only to people who need it to operate, secure or support Hone. 7.3 Security");
    expect(TERMS).not.toMatch(/bound by confidentiality|confidentiality (obligations|agreement)/i);
  });

  it("names Anthropic only as a tool of our own team, on both pages", () => {
    for (const page of [PRIVACY, TERMS, words(CorrectedPrivacy), words(CorrectedTerms)]) {
      expect(page.match(/Anthropic/g)).toHaveLength(1);
      expect(page).toMatch(/Anthropic \(AI tools that our own team uses to build and support Hone[;).]+ They are not part of the product and are not meant to receive client records/i);
    }
  });

  it("no longer says what is not so", () => {
    expect(PRIVACY + TERMS).not.toMatch(/not stored by Hone|Two short-lived|AI features|AI-assisted|passwords are hashed|aggregate, anonymized|and delete it afterwards|TikTok/);
  });

  it("the corrected version says nothing that came with a later release", () => {
    expect(words(CorrectedPrivacy) + words(CorrectedTerms)).not.toMatch(/Turnstile|Persona\b|support tool|platform fee|monthly plan/i);
  });

  it("keeps the version of November 22, 2026 and the corrected one readable", () => {
    for (const old of [words(OldPrivacy), words(OldTerms)]) expect(old).toMatch(/Last updated:? November 22, 2026/);
    for (const old of [words(CorrectedPrivacy), words(CorrectedTerms)]) expect(old).toContain(POLICY_CORRECTED_ON);
    expect(words(CorrectedPrivacy)).toContain("We corrected this policy on");
    expect(words(CorrectedTerms)).toMatch(/We corrected facts in these Terms on [^:]+: the treatments that Hone records, the services in section 7\.4,/);
  });
});
