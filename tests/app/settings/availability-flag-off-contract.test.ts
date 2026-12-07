import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const root = path.resolve(__dirname, "../../../");
const PAGE = readFileSync(
  path.join(root, "app/(app)/settings/availability/page.tsx"),
  "utf8",
);
const off = PAGE.slice(
  PAGE.indexOf("if (!capacityOn)"),
  PAGE.indexOf("\n  }\n", PAGE.indexOf("if (!capacityOn)")),
);
const offCode = off.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
describe("Availability page: flag-OFF contract", () => {
  it("the OFF branch loads studio-wide-only rows (rollback-safe), not the legacy unscoped loaders", () => {
    expect(off).toMatch(/studioWideDefaults\(supabase, studio\.id\)/);
    expect(off).toMatch(/studioWideOverrides\(supabase, studio\.id/);
    expect(off).not.toMatch(/getAvailabilityDefaults\(/);
    expect(off).not.toMatch(/getOverridesForRange\(/);
  });
  it("the OFF branch calls no ON-only loader and renders no scope UI", () => {
    expect(off).not.toMatch(/getActivePractitioners|loadScopedAvailability/);
    expect(off).not.toMatch(/ScopeSelector|PractitionerWeekEditor/);
    expect(offCode).not.toMatch(/practitioner_id/);
  });
});
