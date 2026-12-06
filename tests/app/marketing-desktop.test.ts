import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PRIMARY_NAV } from "@/lib/marketing/content";
function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
const PRIMITIVES = read("app/_components/marketing/primitives.tsx");
describe("one type scale, with room for the glyphs (MKT-03 revision 2)", () => {
  const px = (rem: string) => parseFloat(rem) * 16;
  const clampOf = (key: string) => {
    const m = PRIMITIVES.match(new RegExp(`${key}:\\s*"clamp\\(([\\d.]+)rem,[^,]+,\\s*([\\d.]+)rem\\)"`));
    expect(m, `TYPE_SCALE.${key} is not a rem clamp`).not.toBeNull();
    return { min: px(m![1]), max: px(m![2]) };
  };
  it("the H1 runs about 34px on a phone to 52px on a desktop", () => {
    const d = clampOf("display");
    expect(d.min).toBeGreaterThanOrEqual(34);
    expect(d.min).toBeLessThanOrEqual(40);
    expect(d.max).toBeGreaterThanOrEqual(48);
    expect(d.max).toBeLessThanOrEqual(52);
  });
  it("headings sit below the H1 and above the body", () => {
    expect(clampOf("title").max).toBeLessThan(clampOf("display").max);
    expect(clampOf("subtitle").max).toBeLessThan(clampOf("title").min);
  });
});
describe("navigation", () => {
  it("has no duplicate top-level Treatment memory (it lives in the Product menu)", () => {
    expect(PRIMARY_NAV.filter((i) => i.label === "Treatment memory").length).toBe(0);
    expect(PRIMARY_NAV.some((i) => i.label === "Product")).toBe(true);
  });
});
