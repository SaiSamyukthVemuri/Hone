import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/font/local", () => ({ default: () => ({ className: "", variable: "", style: { fontFamily: "x" } }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/terms" }));
import PrivacyPolicyPage from "@/app/privacy/page";
import PreviousPrivacyPage from "@/app/privacy/2026-11-22/page";
import TermsOfServicePage from "@/app/terms/page";
import PreviousTermsPage from "@/app/terms/2026-11-22/page";
import { PREVIOUS_POLICY_PATHS } from "@/lib/legal/policy-dates";

const render = (page: () => React.ReactNode) => renderToStaticMarkup(createElement(page as never));
const wording = (html: string) =>
  html.slice(html.indexOf("<article"), html.indexOf("</article>")).replace(/<aside[\s\S]*?<\/aside>/, "").replace(/<[^>]+>/g, "")
    .replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, "");

// The hashes are of the pages hone.care served on December 23, 2026, before this change.
describe("the versions of November 22, 2026 stay readable, word for word", () => {
  it.each([
    ["terms", PreviousTermsPage, "02879f1723033df60177a405407a25c33c77c6cfede84a19c9c314d87441f147"],
    ["privacy", PreviousPrivacyPage, "9ac355c1473bf19c20c8bc77c342977bbc7b2bfcf76fc34b34cee132b1b94bac"],
  ] as const)("%s", (_name, page, published) => {
    expect(createHash("sha256").update(wording(render(page))).digest("hex")).toBe(published);
    expect(render(page)).toContain("This is an earlier version, kept for reference.");
  });

  it("the current pages link to them", () => {
    expect(render(TermsOfServicePage)).toContain(`href="${PREVIOUS_POLICY_PATHS.terms}"`);
    expect(render(PrivacyPolicyPage)).toContain(`href="${PREVIOUS_POLICY_PATHS.privacy}"`);
  });
});

describe("who sees what", () => {
  const plain = (page: () => React.ReactNode) => render(page).replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

  it("our staff open client and clinical records only with the studio's permission or when the law requires it", () => {
    const policy = plain(PrivacyPolicyPage);
    expect(policy).toContain("Our staff open these only when the studio has given permission for a support request, or when the law requires it.");
    expect(policy).toContain("This is ordinary administration.");
  });

  it("both documents name the same service categories for a studio's own marketing tools", () => {
    for (const page of [TermsOfServicePage, PrivacyPolicyPage]) {
      expect(plain(page)).toMatch(/generic service category[ ,a-z]* such as consultation, electrolysis, laser, or other/);
    }
  });
});

describe("the services behind Hone's own statistics and error reports are named", () => {
  it.each(["PostHog", "Sentry", "Upstash", "Google (calendar connection", "Vercel"])("in the data processing agreement: %s", (name) => {
    const html = render(TermsOfServicePage);
    expect(html.slice(html.indexOf('id="dpa-subprocessors"'), html.indexOf('id="dpa-data-subject-requests"'))).toContain(name);
  });

  it("the policy says what they receive, and does not call it anonymous", () => {
    const html = render(PrivacyPolicyPage).replace(/&#x27;/g, "'").replace(/\s+/g, " ");
    for (const name of ["PostHog", "Sentry", "Upstash", "Vercel"]) expect(html).toContain(name);
    expect(html).toContain("so this information is not anonymous");
    expect(html).not.toMatch(/anonymized analysis|passwords are hashed/);
  });
});
