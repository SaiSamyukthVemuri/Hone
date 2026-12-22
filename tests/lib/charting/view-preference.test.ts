import { describe, expect, it } from "vitest";
import {
  CHARTING_VIEW_KEY,
  chartingViewFromMetadata,
  readChartingView,
  strictChartingView,
  withChartingView,
} from "@/lib/charting/view-preference";
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
describe("the default is New for anything unexpected", () => {
  it.each([undefined, null, "", "New", "NEW", " new", "new ", "current ", "old", 1, true, {}, ["new"], "new\n"])(
    "reads %j as new",
    (v) => {
      expect(strictChartingView(v)).toBeNull();
      expect(readChartingView(v)).toBe("new");
    },
  );
  it("reads exactly the two stored values", () => {
    expect(readChartingView("new")).toBe("new");
    expect(readChartingView("current")).toBe("current");
  });
  it("reads missing, empty and malformed metadata as new", () => {
    for (const m of [undefined, null, "x", 5, [], {}, { other: "new" }, { [CHARTING_VIEW_KEY]: "bogus" }]) {
      expect(chartingViewFromMetadata(m)).toBe("new");
    }
    expect(chartingViewFromMetadata({ [CHARTING_VIEW_KEY]: "new" })).toBe("new");
    expect(chartingViewFromMetadata({ [CHARTING_VIEW_KEY]: "current" })).toBe("current");
  });
});
describe("the write merges: every other profile key survives", () => {
  it("keeps all other keys, including nested values, and sets only the one key", () => {
    const existing = { full_name: "Avery Example", nested: { a: [1, 2], b: null }, flag: false };
    const out = withChartingView(existing, "new");
    expect(out).toEqual({ ...existing, [CHARTING_VIEW_KEY]: "new" });
    expect(existing).not.toHaveProperty(CHARTING_VIEW_KEY);
  });
  it("replaces only its own previous value", () => {
    expect(withChartingView({ x: 1, [CHARTING_VIEW_KEY]: "new" }, "current")).toEqual({
      x: 1,
      [CHARTING_VIEW_KEY]: "current",
    });
  });
  it("stores only the key when the existing metadata is absent or not an object", () => {
    for (const e of [undefined, null, "s", 3, ["a"]]) {
      expect(withChartingView(e, "new")).toEqual({ [CHARTING_VIEW_KEY]: "new" });
    }
  });
  it("does not carry a __proto__ key", () => {
    const e = JSON.parse('{"__proto__":{"polluted":true},"keep":1}');
    const out = withChartingView(e, "new");
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(out.keep).toBe(1);
  });
});
describe("the presentation preference is client-safe", () => {
  it("the module reads no environment variable and no database (it is client-safe)", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of ["lib/charting/view-preference.ts"]) {
      expect(readFileSync(f, "utf8").replace(/\/\/.*$/gm, ""), f).not.toMatch(/process\.env|HONE_CHARTING|createClient|server-only/);
    }
  });
});
