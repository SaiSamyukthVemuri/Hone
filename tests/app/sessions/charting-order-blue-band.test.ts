import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
const FORM = read(
  "app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx",
);
const SUMMARY = read("components/last-session-summary.tsx");
const CLIENT_PAGE = read("app/(app)/clients/[id]/page.tsx");
describe("charting field order (Chloe's exact flow)", () => {
  it("Area -> Frequency -> Mode -> Modality -> Probe and lot -> Readings -> Hairs -> Minutes", () => {
    const anchors = [
      "<MultiAreaEditor",
      '>Machine frequency</span>',
      '>Mode</span>',
      '>Modality</span>',
      '>Probe</span>',
      '>Probe lot/batch number</span>',
      '"Confirm lot/batch"',
      '>Treatment readings</span>',
      '>Hairs treated</span>',
      '>Minutes performed (optional)</span>',
    ];
    let prev = -1;
    for (const anchor of anchors) {
      const idx = FORM.indexOf(anchor);
      expect(idx, anchor).toBeGreaterThan(prev);
      prev = idx;
    }
  });
  it("Thermolysis pulse count renders within Treatment readings, after intensity and before Hairs treated", () => {
    const readingsIdx = FORM.indexOf(">Treatment readings</span>");
    const hairsIdx = FORM.indexOf(">Hairs treated</span>");
    expect(readingsIdx).toBeGreaterThan(-1);
    expect(hairsIdx).toBeGreaterThan(readingsIdx);
    const thermoPlacementIdx = FORM.indexOf("{thermoSection}", readingsIdx);
    expect(thermoPlacementIdx).toBeGreaterThan(readingsIdx);
    expect(thermoPlacementIdx).toBeLessThan(hairsIdx);
    const thermoBlock = FORM.slice(
      FORM.indexOf("const thermoSection ="),
      FORM.indexOf("const galvSection ="),
    );
    expect(thermoBlock).toMatch(/>Thermolysis pulse count<\/span>/);
    expect(thermoBlock.indexOf("Thermolysis intensity %")).toBeLessThan(
      thermoBlock.indexOf(">Thermolysis pulse count</span>"),
    );
  });
  it("sticky machine frequency from PR #203 still seeds the draft", () => {
    expect(FORM).toMatch(
      /machineFrequency: defaultMachineFrequency\?\.trim\(\) \|\| ""/,
    );
  });
  it("save payload and copy-settings are unchanged (layout-only move)", () => {
    expect(FORM).toMatch(/machineFrequency: \(draft\.machineFrequency \|\| null\) as/);
    expect(FORM).toMatch(/minutesPerformed:/);
    expect(FORM).toMatch(/buildTreatmentSetupDraftPatch\(source, firstEntry, linkable\)/);
    expect(FORM).toMatch(/<ProbePicker/);
    expect(FORM).toMatch(/>Energy level \(EL\)<\/span>/);
  });
});
describe("From last visit, for today is blue treatment-memory context", () => {
  it("both variants use blue styling", () => {
    expect(SUMMARY).toMatch(
      /attached\s*\n?\s*\? "rounded-b-lg border-t border-blue-200 bg-blue-50/,
    );
    expect(SUMMARY).toMatch(
      /: "rounded-md border border-blue-200 bg-blue-50/,
    );
    expect(SUMMARY).toMatch(/text-blue-800 dark:text-blue-300/);
  });
  it("no amber/yellow warning styling remains in the band", () => {
    expect(SUMMARY).not.toMatch(/amber-/);
    expect(SUMMARY).not.toMatch(/yellow-/);
  });
  it("content logic from PR #203 is unchanged: pre-client source, attached, once, omit-empty", () => {
    // The Sessions tab body moved into SessionsTab; page.tsx mounts it with the pre-client plan.
    const tab = readFileSync("app/(app)/clients/[id]/_profile/tabs/SessionsTab.tsx", "utf8");
    expect(CLIENT_PAGE).toMatch(/\{activeTab === "sessions" && \(\s*<SessionsTab[\s\S]*?preClientWatchPlan=\{preClientWatchPlan\}/);
    expect(CLIENT_PAGE.match(/<FromLastVisitForToday/g) ?? []).toHaveLength(0);
    expect(tab).toMatch(
      /<FromLastVisitForToday[\s\S]{0,60}summary=\{preClientWatchPlan\}[\s\S]{0,40}attached/,
    );
    expect(tab.match(/<FromLastVisitForToday/g)?.length).toBe(1);
    expect(tab).toMatch(/hasFromLastVisitContent\(preClientWatchPlan\)/);
    expect(SUMMARY).toMatch(/Watch:<\/span>/);
    expect(SUMMARY).toMatch(/Plan:<\/span>/);
  });
});
