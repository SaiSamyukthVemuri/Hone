import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MARKETING_PAGES } from "@/lib/marketing/content";

// HON-124 item 6. PostHog and Vercel analytics start ONLY from the marketing surface, and the allow-list that decides where analytics
// may run (isMarketingPath) is MARKETING_PAGES. If a page is listed there but does not mount the surface, analytics silently never
// runs on it; if a page mounts it but is not listed, the route check refuses it. So every listed path must resolve to a page that
// mounts MarketingSurface, directly or through PolicyLayout.

const ROOT = process.cwd();
const pageFile = (path: string) => join(ROOT, "app", path === "/" ? "" : path, "page.tsx");
const read = (f: string) => readFileSync(f, "utf8");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("every marketing page mounts the marketing surface", () => {
  it("the list is not empty (positive control)", () => {
    expect(MARKETING_PAGES.length).toBeGreaterThanOrEqual(12);
  });

  it("PolicyLayout, which the policy pages use, mounts it", () => {
    expect(strip(read(join(ROOT, "app/_components/PolicyLayout.tsx")))).toMatch(/<MarketingSurface\b/);
  });

  for (const { path } of MARKETING_PAGES) {
    it(`${path} has a page that mounts MarketingSurface`, () => {
      const file = pageFile(path);
      expect(existsSync(file), `${file} exists`).toBe(true);
      const src = strip(read(file));
      expect(src, `${path} mounts MarketingSurface directly or through PolicyLayout`).toMatch(/<MarketingSurface\b|<PolicyLayout\b/);
    });
  }

  it("negative control: the matcher refuses a page that mounts neither", () => {
    expect("export default function Page() { return <main /> }").not.toMatch(/<MarketingSurface\b|<PolicyLayout\b/);
  });
});
