import { expect, it } from "vitest";

import { DEFAULT_CATEGORIES, resolveCategory, type ExpenseCategory } from "@/lib/practice-finance/categories";

function category(key: string, mergedInto: string | null = null): ExpenseCategory {
  return { key, label: key, kind: "operating", consumable: false, builtIn: false, archived: false, mergedInto };
}

it("returns the last matching row, including archived overrides and merge targets", () => {
  const first = category("rent");
  const merged = category("rent", "space");
  const space = category("space");
  const archived = { ...space, archived: true, label: "Former studio rent" };
  const set = [first, merged, space, archived];
  expect(resolveCategory("space", set)).toBe(archived);
  expect(resolveCategory("rent", set)).toBe(archived);
  expect(resolveCategory("rent", [...set, first])).toBe(first);
});

it("uses the current category objects after a refresh, rename or merge", () => {
  const original = category("supplies");
  const fresh = { ...original };
  const set = [fresh, category("stock")];
  expect(resolveCategory("supplies", [original])).toBe(original);
  expect(resolveCategory("supplies", set)).toBe(fresh);
  set[0] = { ...fresh, label: "Materials" };
  expect(resolveCategory("supplies", set)).toBe(set[0]);
  set[0] = category("supplies", "stock");
  expect(resolveCategory("supplies", set)).toBe(set[1]);
});

it("stops at the last existing row for a missing target and at the first repeated row for a cycle", () => {
  const start = category("start", "a");
  const a = category("a", "b");
  const b = category("b", "a");
  const dangling = category("b", "rent");
  expect(resolveCategory("start", [start, a, dangling])).toBe(dangling);
  expect(resolveCategory("start", [start, a, b])).toBe(a);
  expect(resolveCategory("b", [start, a, b])).toBe(b);
  const self = category("self", "self");
  expect(resolveCategory("self", [self])).toBe(self);
});

it("follows a long chain through the last duplicate without a depth cutoff", () => {
  const chain = Array.from({ length: 1_000 }, (_, i) => category(String(i), String(i + 1)));
  const target = category("1000");
  expect(resolveCategory("0", [category("500"), ...chain, target])).toBe(target);
});

it("only falls back to defaults or a new operating category when the original key is absent", () => {
  const retail = DEFAULT_CATEGORIES.find((x) => x.key === "retail")!;
  expect(resolveCategory("retail", [])).toBe(retail);
  expect(resolveCategory("retail")).toBe(retail);
  expect(resolveCategory("__proto__", [])).toEqual(category("__proto__"));
  const emptyTarget = category("old", "");
  expect(resolveCategory("old", [emptyTarget, category("")])).toBe(emptyTarget);
});
