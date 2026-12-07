import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
const read = (p: string) => readFileSync(p, "utf8");
const code = (p: string) =>
  read(p)
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
const EDIT = code("app/(app)/clients/[id]/edit/page.tsx");
const LIST = code("app/(app)/clients/UnarchiveRowControl.tsx");
const ARCHIVE = code("app/(app)/clients/[id]/edit/ArchiveClientControl.tsx");
describe("UI-04: both unarchive controls report their own progress", () => {
  it("the PAIR is now consistent: destructive is danger, restorative is not", () => {
    expect(ARCHIVE).toMatch(/<PendingButton variant="danger"/);
    expect(EDIT).not.toMatch(/variant="danger"/);
    expect(LIST).not.toMatch(/variant="danger"/);
  });
  it("adds no dependency", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies: Record<string, string> };
    expect(Object.keys(pkg.dependencies).length).toBe(21);
  });
});
