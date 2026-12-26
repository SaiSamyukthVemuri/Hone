import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

import { PLATFORM_FEE_WORDING_VERSION } from "@/lib/billing/platform-fee-copy";

// Security: the database takes any name that isn't a draft, so a test site's name is stopped here.
const allowed = (name: string, testSite: boolean) => /^(draft-)?\d{4}-\d{2}-\d{2}$/.test(name) || (testSite && /^test-site-\d{4}-\d{2}-\d{2}$/.test(name));

it("the fee's wording is a dated draft or a dated approved text; a test site's name only where no daily job is scheduled", () => {
  const { crons } = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: unknown[] };
  expect(allowed(PLATFORM_FEE_WORDING_VERSION, crons.length === 0), PLATFORM_FEE_WORDING_VERSION).toBe(true);
});

it("refuses a test site's name on a site with daily jobs", () => {
  for (const name of ["test-site-2026-12-24", "test", "kappa-2026-12-24", "e2e-v1"]) expect(allowed(name, false)).toBe(false);
  expect(allowed("test-site-2026-12-24", true)).toBe(true);
});
