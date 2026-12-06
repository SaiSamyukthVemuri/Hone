import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MarketingFooter } from "@/app/_components/MarketingFooter";
import { CONTACT_EMAIL } from "@/lib/marketing/content";

// HON-93, Privacy addendum C.4: pages a studio's text links to carry a REDUCED footer, so Hone reads as the booking software, not the
// brand: no taglines, no "(c) Hone"; the website-support line and Privacy / Terms stay.
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;|&rsquo;/g, "'").replace(/\s+/g, " ");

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
  it("/manage and /intake (and the intake thank-you page) use it; the default footer is unchanged elsewhere", () => {
    for (const f of ["app/manage/[token]/page.tsx", "app/intake/[token]/page.tsx", "app/intake/thank-you/page.tsx"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).toContain('<MarketingFooter variant="studio-link" />');
      expect(src, f).not.toMatch(/<MarketingFooter \/>/);
    }
    expect(text(renderToStaticMarkup(createElement(MarketingFooter)))).toContain("Treatment memory, made carefully.");
  });
});
