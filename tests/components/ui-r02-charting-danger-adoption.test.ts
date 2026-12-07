import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
const read = (p: string) => readFileSync(p, "utf8");
const code = (p: string) =>
  read(p)
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
const DONE = code("app/(app)/clients/[id]/sessions/[sessionId]/DoneChartingButton.tsx");
const ARCHIVE = code("app/(app)/clients/[id]/edit/ArchiveClientControl.tsx");
describe("UI-R02: the charting done-boundary uses the primitives", () => {
  it("every styled control is a Button; only the invisible backdrop stays raw", () => {
    expect((DONE.match(/<Button\b/g) ?? []).length).toBe(3);
    expect((DONE.match(/<button\b/g) ?? []).length).toBe(1);
    expect(DONE).toMatch(/<button[\s\S]{0,120}aria-label="Close"/);
  });
  it("the CLINICAL stamp now has a real in-flight state, not just opacity", () => {
    expect(DONE).toMatch(/pending=\{pending\}/);
    expect(DONE).toMatch(/busyLabel="Marking…"/);
  });
});
describe("UI-R02: the destructive archive control", () => {
  it("LEAF_CONTROL_PRESS is never used without a colour of its own", () => {
    expect(ARCHIVE).toMatch(/active:bg-red-100/);
    expect(ARCHIVE).toMatch(/dark:active:bg-red-900\/40/);
  });
  it("only the committed step is solid danger", () => {
    expect((ARCHIVE.match(/variant="danger"/g) ?? []).length).toBe(1);
    expect(ARCHIVE).toMatch(/<Button type="button" variant="secondary"/);
  });
});
describe("UI-R02: what this slice did NOT do", () => {
  it("adds no dependency and no animation library", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies: Record<string, string> };
    for (const banned of ["framer-motion", "lucide-react", "clsx", "tailwind-merge", "@astryxdesign/core"]) {
      expect(Object.keys(pkg.dependencies)).not.toContain(banned);
    }
  });
  it("fabricates no optimistic clinical state — the stamp is still server-confirmed", () => {
    expect(DONE).toMatch(/const res = await markAction\(fd\)/);
    expect(DONE).toMatch(/if \(res\.ok\) \{\s*proceed\(\)/);
    expect(DONE).not.toMatch(/proceed\(\);\s*await markAction/);
  });
});
