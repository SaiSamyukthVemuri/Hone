// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/font/local", () => ({ default: () => ({ className: "", variable: "", style: { fontFamily: "x" } }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/terms" }));
import PrivacyPolicyPage from "@/app/privacy/page";
import PreviousPrivacyPage from "@/app/privacy/2026-11-22/page";
import CorrectedPrivacyPage from "@/app/privacy/2026-11-22-corrected/page";
import TermsOfServicePage from "@/app/terms/page";
import PreviousTermsPage from "@/app/terms/2026-11-22/page";
import CorrectedTermsPage from "@/app/terms/2026-11-22-corrected/page";
import { POLICY_CORRECTED_ON, PREVIOUS_POLICY_PATHS } from "@/lib/legal/policy-dates";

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
    ["corrected terms", CorrectedTermsPage, "c01cb498dcdfecc43a111a01eaa44db7ba0360c182b9d4ef1858ae6596b4984f"],
    ["corrected privacy", CorrectedPrivacyPage, "e2f1e26223a70b224b2820646adf573c780849307da396d825e18da784941bcb"],
  ] as const)("%s", (_name, page, published) => {
    expect(createHash("sha256").update(wording(page)).digest("hex")).toBe(published);
    expect(render(page)).toContain("This is an earlier version, kept for reference.");
  });

  it("the current pages link to them", () => {
    expect(render(TermsOfServicePage)).toContain(`href="${PREVIOUS_POLICY_PATHS.terms}"`);
    expect(render(PrivacyPolicyPage)).toContain(`href="${PREVIOUS_POLICY_PATHS.privacy}"`);
  });
});

describe("who sees what", () => {
  const plain = (page: () => React.ReactNode) => parsed(page).body.textContent!.replace(/\s+/g, " ");

  it("our staff open client and clinical records only with the studio's permission or when the law requires it", () => {
    const policy = plain(PrivacyPolicyPage);
    expect(policy).toContain("Our rule is that our staff open these only when the studio has given permission for a support request, or when the law requires it.");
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
