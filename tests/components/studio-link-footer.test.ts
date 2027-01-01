import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MarketingFooter } from "@/app/_components/MarketingFooter";
import { CONTACT_EMAIL } from "@/lib/marketing/content";
function text(html: string): string {
  let out = html;
  for (let prev = ""; prev !== out; ) {
    prev = out;
    out = out.replace(/<[^>]+>/g, "");
  }
  return out.replace(/&#x27;|&rsquo;/g, "'").replace(/\s+/g, " ");
}
describe("the reduced footer on pages a text links to", () => {
  const html = renderToStaticMarkup(createElement(MarketingFooter, { variant: "studio-link" }));
  it("says booking software by Hone, the website-support address, and Privacy and Terms only", () => {
    const t = text(html);
    expect(t).toContain(`Booking software by Hone. For problems with this website: ${CONTACT_EMAIL}.`);
    expect(t).toContain("About your appointment or treatment: contact your studio directly.");
    expect(html).toContain('href="/privacy"');
    expect(html).toContain('href="/terms"');
  });
  it("drops the marketing taglines, the copyright line and the sign-in link", () => {
    const t = text(html);
    expect(t).not.toContain("Treatment memory");
    expect(t).not.toContain("©");
    expect(html).not.toContain('href="/login"');
  });
  // Which page shows it, and for whom: tests/app/older-account-pages.test.ts.
  it("the default footer is unchanged", () => {
    expect(text(renderToStaticMarkup(createElement(MarketingFooter)))).toContain("Treatment memory, made carefully.");
  });
});
