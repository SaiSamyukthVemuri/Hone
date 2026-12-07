import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  toDashboardPrepSummary,
  toDisclosureSummary,
} from "@/lib/dashboard/dashboard-prep-summary";
const PAGE = readFileSync(
  join(process.cwd(), "app/(app)/dashboard/page.tsx"),
  "utf8",
);
const CODE = PAGE.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
describe("the disclosure projection cannot carry the plan note", () => {
  it("drops `remember` AT RUNTIME, not merely in the type", () => {
    const full = toDashboardPrepSummary({
      memory: null,
      unavailable: false,
      planNote: "SENTINEL-PLAN-NOTE",
    });
    expect(full.remember).toBe("SENTINEL-PLAN-NOTE");
    const narrow = toDisclosureSummary(full);
    expect(Object.keys(narrow).sort()).toEqual([
      "compactSummary",
      "hasTreatment",
      "unavailable",
    ]);
    expect(JSON.stringify(narrow)).not.toContain("SENTINEL-PLAN-NOTE");
    expect("remember" in narrow).toBe(false);
  });
  it("the page passes the NARROW projection to the client component", () => {
    expect(CODE).toMatch(/summary=\{toDisclosureSummary\(prepSummary\)\}/);
    expect(CODE).not.toMatch(/summary=\{prepSummary\}/);
  });
});
describe("Today never contradicts itself about the relationship", () => {
  const safety = readFileSync(join(process.cwd(), "app/(app)/dashboard/row-safety-lines.tsx"), "utf8");
  it("reports failure independently of whether a caution or prior treatment was found", () => {
    expect(CODE).toMatch(/<RowSafetyLines\b[^>]*unavailable=\{workflow \? workflow\.unavailable : prepSummary\.unavailable\}/);
    expect(safety).toMatch(/\{unavailable && \(\s*<span[^>]*data-testid="today-row-unavailable"[^>]*>\s*\{CLINICAL_UNAVAILABLE_HEADLINE\}/);
  });
  it("requires affirmative absence from BOTH reads before calling someone a new client", () => {
    expect(CODE.match(/New client · No charted history yet/g) ?? []).toHaveLength(1);
    expect(CODE).toMatch(/\{workflow && !workflow\.unavailable && !workflow\.hasHistory && !prepSummary\.hasTreatment && !prepSummary\.unavailable && \(\s*<p[^>]*>New client · No charted history yet<\/p>/);
  });
  it("withholds an unreadable caution and never fills a failed read with a negative clinical finding", () => {
    for (const [prop, field] of [["caution", "caution"], ["cautionSource", "notesSourceLabel"]]) {
      expect(CODE).toContain(prop + "={workflow && !workflow.unavailable && workflow.hasHistory ? workflow." + field + " : null}");
    }
    expect(CODE).not.toMatch(/No watch\/plan note\.|Latest setup: \{workflow\.setup \?\?/);
  });
  it("preserves the independent treatment read even when the workflow cannot answer", () => {
    expect(CODE).toMatch(/\{\(prepSummary\.hasTreatment \|\| prepSummary\.unavailable\) && \(\s*<DashboardTreatmentMemory\b/);
  });
});
