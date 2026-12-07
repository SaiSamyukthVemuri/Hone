import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const root = path.resolve(__dirname, "../../../");
const PAGE = readFileSync(
  path.join(root, "app/(app)/settings/availability/page.tsx"),
  "utf8",
);
const OFF_GATE = "if (!hoursOn)";
const off = PAGE.slice(
  PAGE.indexOf(OFF_GATE),
  PAGE.indexOf("\n  }\n", PAGE.indexOf(OFF_GATE)),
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
  it("HON-48 (5 Dec): the OFF branch's one practitioner-scoped read is the saved-hours COUNT, which only shows a line and fails closed", () => {
    expect(offCode.match(/savedPersonalHoursExist\(/g)).toHaveLength(1);
    expect(offCode).toMatch(/savedPersonalHoursExist\(supabase, studio\.id, null, today\)/);
    expect(offCode).toMatch(/<PractitionerHoursSwitch enabled=\{false\} savedHoursKept=\{savedKept\} \/>/);
    expect(offCode.match(/\bsavedKept\b/g)).toHaveLength(2);
    const helper = readFileSync(path.join(root, "lib/booking/practitioner-hours.ts"), "utf8");
    const fn = helper.slice(helper.indexOf("export async function savedPersonalHoursExist"));
    expect(fn).toMatch(/select\("id", \{ count: "exact", head: true \}\)/);
    expect(fn).toMatch(/catch \{\s*return false;\s*\}/);
    expect(fn).toMatch(/if \(weekly\.error \|\| dated\.error\) return false;/);
  });
});
