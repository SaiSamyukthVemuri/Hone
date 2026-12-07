import { afterEach, beforeEach, describe, expect, it } from "vitest";
import sitemap from "@/app/sitemap";
import { marketingMetadata } from "@/lib/marketing/metadata";
describe("/sms-consent is public but not indexed", () => {
  const prev = process.env.VERCEL_ENV;
  beforeEach(() => { process.env.VERCEL_ENV = "production"; });
  afterEach(() => { if (prev === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = prev; });
  for (const path of ["/sms-consent", "/sms-terms"]) {
    it(`${path} is noindex even in production and not in the sitemap`, () => {
      expect((marketingMetadata(path).robots as { index: boolean }).index).toBe(false);
      expect(sitemap().map((e) => e.url).join("\n")).not.toContain(path.slice(1));
    });
  }
});
