import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MW = readFileSync(join(process.cwd(), "lib/supabase/middleware.ts"), "utf8");

const EXACT_PUBLIC = [
  "/",
  "/pricing",
  "/demo",
  "/privacy",
  "/terms",
  "/electrolysis-software",
  "/features/treatment-memory",
  "/features/booking-calendar",
  "/features/charting-records",
  "/resources",
  "/sitemap.xml",
  "/robots.txt",
];

describe("middleware public-route allowlist", () => {
  it("allowlists every shipped marketing route by exact match", () => {
    for (const p of EXACT_PUBLIC) {
      expect(MW.includes(`pathname === "${p}"`), `missing public route: ${p}`).toBe(true);
    }
  });

  it("allowlists the resource articles via the /resources/ prefix", () => {
    expect(MW).toMatch(/pathname\.startsWith\("\/resources\/"\)/);
  });
});
