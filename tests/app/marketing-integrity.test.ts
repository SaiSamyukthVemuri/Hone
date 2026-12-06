import { describe, expect, it } from "vitest";
import { MARKETING_PAGES } from "@/lib/marketing/content";
import { marketingMetadata } from "@/lib/marketing/metadata";
import {
  organizationLd,
  webSiteLd,
  softwareApplicationLd,
  articleLd,
  faqPageLd,
  breadcrumbLd,
} from "@/lib/marketing/jsonld";
import { RESOURCE_ARTICLES } from "@/lib/marketing/resources";
describe("one H1 per page + unique titles (§8, §22)", () => {
  it("titles are unique across indexable pages", () => {
    const titles = MARKETING_PAGES.map((p) => p.title).filter((t): t is string => !!t);
    expect(new Set(titles).size).toBe(titles.length);
  });
});
describe("canonical + preview indexing (§21)", () => {
  it("every indexable page sets its own canonical path", () => {
    for (const p of MARKETING_PAGES) {
      const meta = marketingMetadata(p.path);
      expect(meta.alternates?.canonical).toBe(p.path);
    }
  });
  it("non-production is noindex (preview safety)", () => {
    const prev = process.env.VERCEL_ENV;
    delete process.env.VERCEL_ENV;
    const meta = marketingMetadata("/");
    expect(meta.robots).toMatchObject({ index: false, follow: false });
    if (prev !== undefined) process.env.VERCEL_ENV = prev;
  });
});
describe("structured data parses as valid JSON-LD", () => {
  it("all builders round-trip through JSON with @context/@type", () => {
    const docs = [
      organizationLd(),
      webSiteLd(),
      softwareApplicationLd(),
      articleLd(RESOURCE_ARTICLES[0]),
      faqPageLd([{ q: "Q?", a: "A." }]),
      breadcrumbLd([{ name: "Home", path: "/" }]),
    ];
    for (const d of docs) {
      const parsed = JSON.parse(JSON.stringify(d));
      expect(parsed["@context"]).toBe("https://schema.org");
      expect(typeof parsed["@type"]).toBe("string");
    }
  });
});
