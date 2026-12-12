import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
const PAGE = readFileSync("app/(app)/clients/[id]/page.tsx", "utf8");
describe("the Notes tab holds what Treatment held", () => {
  it("renders the clinical notes, budget, treatment plans, pinned notes and personal notes, all on Notes", () => {
    const at = PAGE.indexOf('{activeTab === "notes" && (\n        <>');
    expect(at).toBeGreaterThan(-1);
    expect(PAGE.indexOf('{activeTab === "notes"', at + 1)).toBe(-1);
    const NOTES = PAGE.slice(at);
    for (const marker of [
      "{pinnedNotesCard}",
      "<ClientPersonalNotesEditor",
      "{clinicalNoteSections && (",
      "<TreatmentPlansCard",
      "{budgetContext &&",
      '{budgetContext?.status === "unavailable" && (',
    ]) {
      expect(NOTES, marker).toContain(marker);
    }
    expect(PAGE).not.toMatch(/activeTab === "treatment"/);
  });
  it("no producer in app/, components/ or lib/ emits the retired treatment tab (links, redirects, router pushes, emails)", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.(ts|tsx|mjs|js)$/.test(e.name)) {
          const code = readFileSync(full, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
          if (/tab=treatment\b/.test(code) || /["']tab["']\s*,\s*["']treatment["']/.test(code) || /\btab:\s*["']treatment["']/.test(code)) offenders.push(full);
        }
      }
    };
    for (const root of ["app", "components", "lib"]) walk(root);
    expect(offenders).toEqual([]);
  });
});
