// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/font/local", () => ({ default: () => ({ className: "", variable: "", style: { fontFamily: "x" } }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/terms" }));
import PrivacyPolicyPage from "@/app/privacy/page";
import EarlierPrivacyPage, { generateStaticParams } from "@/app/privacy/[version]/page";
import PreviousPrivacyPage from "@/app/privacy/2026-11-22/page";
import CorrectedPrivacyPage from "@/app/privacy/2026-11-22-corrected/page";
import TermsOfServicePage from "@/app/terms/page";
import EarlierSmsTermsPage from "@/app/sms-terms/2026-11-22/page";
import PreviousTermsPage from "@/app/terms/2026-11-22/page";
import CorrectedTermsPage from "@/app/terms/2026-11-22-corrected/page";
import { EARLIER_PRIVACY_PATH, POLICY_CORRECTED_ON, policyDates, POLICY_PUBLISHED_ON, PREVIOUS_POLICY_PATHS, PRIVACY_PUBLISHED_ON } from "@/lib/legal/policy-dates";

const render = (page: () => React.ReactNode) => renderToStaticMarkup(createElement(page as never));
const parsed = (page: () => React.ReactNode) => new DOMParser().parseFromString(render(page), "text/html");
const wording = (page: () => React.ReactNode) => {
  const article = parsed(page).querySelector("article")!;
  article.querySelector("aside")?.remove();
  return article.textContent!.replace(/\s+/g, "").replaceAll(POLICY_CORRECTED_ON.replace(/\s+/g, ""), "<the day of the correction>");
};

// November 22: the pages hone.care served on December 23, 2026. The corrected pages: those of the cookie release.
describe("the earlier versions stay readable, word for word", () => {
  it.each([
    ["terms of November 22", PreviousTermsPage, "02879f1723033df60177a405407a25c33c77c6cfede84a19c9c314d87441f147"],
    ["privacy of November 22", PreviousPrivacyPage, "9ac355c1473bf19c20c8bc77c342977bbc7b2bfcf76fc34b34cee132b1b94bac"],
    ["corrected terms", CorrectedTermsPage, "7984f9b60fbc96881aee57d876db5d0a6e91ffd2e66727714beb08fa65dc5ffd"],
    ["corrected privacy", CorrectedPrivacyPage, "287929f628490588758e2b902ee4e23e17625242305d6d29e2e0a4eba9409e59"],
  ] as const)("%s", (_name, page, published) => {
    expect(createHash("sha256").update(wording(page)).digest("hex")).toBe(published);
    expect(render(page)).toContain("This is an earlier version, kept for reference.");
  });

  it("the Privacy Policy of the Terms release stays readable under its own day, word for word, with a note that names both days", () => {
    const html = render(EarlierPrivacyPage);
    expect(generateStaticParams()).toEqual([{ version: POLICY_PUBLISHED_ON }]);
    expect(EARLIER_PRIVACY_PATH).toBe("/privacy/" + POLICY_PUBLISHED_ON);
    expect(createHash("sha256").update(wording(EarlierPrivacyPage).replaceAll(policyDates().published.replace(/\s/g, ""), "DAY")).digest("hex")).toBe("ad6bc651229a3f76662171fd780916da65c3cd32a4941ca41e1d58bccead700c");
    expect(html).not.toMatch(/our rule|open these only|permission for a support request|Open client or clinical records/i);
    const note = html.slice(html.indexOf("<aside"), html.indexOf("</aside>")).replace(/<[^>]+>/g, "").replaceAll("’", "'").replace(/\s+/g, " ");
    expect(note).toContain(`This is an earlier version of Hone's Privacy Policy. It was updated on ${policyDates().published}. If you had a Hone account before ${policyDates(PRIVACY_PUBLISHED_ON).published}, it can still apply to you until the day named in our email about the newer version. The current version is at hone.care/privacy.`);
  });

  it("the SMS Terms from before the texting release stay readable, word for word, with a note that names the day", () => {
    const html = render(EarlierSmsTermsPage);
    expect(createHash("sha256").update(wording(EarlierSmsTermsPage)).digest("hex")).toBe("520c0cc645a78bc9d3fa9a81b499166dc3e19551001605fa98c0f4abb6dfe2f0");
    const note = html.slice(html.indexOf("<aside"), html.indexOf("</aside>")).replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
    expect(note).toContain(`This is an earlier version of the SMS Terms. If you had a Hone account before ${policyDates(PRIVACY_PUBLISHED_ON).published}, it can still apply to you until the day named in our email about the newer version. The current version is at hone.care/sms-terms.`);
  });

  it("the current pages link to them", () => {
    expect(render(TermsOfServicePage)).toContain(`href="${PREVIOUS_POLICY_PATHS.terms}"`);
    const policy = render(PrivacyPolicyPage);
    expect(policy).toContain(`href="${EARLIER_PRIVACY_PATH}"`);
    if (!policyDates(PRIVACY_PUBLISHED_ON).draft) expect(policy).toContain(`href="${PREVIOUS_POLICY_PATHS.privacy}"`);
  });
});

describe("who sees what", () => {
  const plain = (page: () => React.ReactNode) => parsed(page).body.textContent!.replace(/\s+/g, " ");

  it("the policy promises no rule for when our staff open client and clinical records, and says what is ordinary administration", () => {
    const policy = plain(PrivacyPolicyPage);
    expect(policy).not.toMatch(/our rule|given permission for a support request|when the law requires it/i);
    expect(policy).toContain("This is ordinary administration.");
  });

  it("both documents say that no type of treatment or service goes to a studio's marketing provider", () => {
    for (const page of [TermsOfServicePage, PrivacyPolicyPage]) {
      expect(plain(page)).toContain("the type of treatment or service");
      expect(plain(page)).not.toContain("service category");
    }
  });

  it("the policy says what the support tool can show, and who can technically reach the records", () => {
    const policy = plain(PrivacyPolicyPage);
    expect(policy).toContain("Our support tool shows these only when the studio’s owner allows it, and only for the time the owner allowed.");
    expect(policy).toContain("Our support tool cannot open them. The people who run Hone’s database can technically reach the records in it, and the product does not keep a record of that access yet.");
  });
});

describe("the services behind Hone's own statistics and error reports are named", () => {
  it.each(["PostHog", "Sentry", "Upstash", "Google (sign-in, for a person who chooses it, the calendar connection", "Vercel"])("in the data processing agreement: %s", (name) => {
    const html = render(TermsOfServicePage);
    expect(html.slice(html.indexOf('id="dpa-subprocessors"'), html.indexOf('id="dpa-data-subject-requests"'))).toContain(name);
  });

  it("the policy says what they receive, that analytics waits for a yes, and does not call it anonymous", () => {
    const html = render(PrivacyPolicyPage).replace(/&#x27;/g, "'").replace(/\s+/g, " ");
    for (const name of ["PostHog", "Sentry", "Upstash", "Vercel"]) expect(html).toContain(name);
    for (const words of ["Analytics is optional. It stays off until you accept it", "Receives reports of errors from your browser and our server whatever you choose", "Open Cookie preferences at the bottom of our public website"]) {
      expect(html).toContain(words);
    }
    expect(html).not.toMatch(/anonymous|anonymized|passwords are hashed/);
  });
});
