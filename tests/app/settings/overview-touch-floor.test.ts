import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("Settings overview touch floor", () => {
  const src = readFileSync("app/(app)/settings/page.tsx", "utf8");
  it("the directory shortcuts and category headings use CONTROL_MIN_TOUCH with the fine-pointer relaxation", () => {
    const uses = src.match(/cx\(CONTROL_MIN_TOUCH, "pointer-fine:min-h-10/g) ?? [];
    expect(uses.length).toBe(2);
  });
  it("no overview link keeps a bare min-h-10", () => {
    expect(src).not.toMatch(/(?<!pointer-fine:)min-h-10/);
  });
});
