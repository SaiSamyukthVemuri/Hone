import { it, expect } from "vitest";
import { currentOffers, firstYear, moneyCents, parseLibrary, retireOffer, saveOffer } from "@/preview/offers/offer-library";
import { previewOffer } from "@/preview/offers/offer-preview";

const draft = { name: "Starter", plan: "solo", terms: { kind: "percent", months: 6, percent: 50 } } as const;

it("saves independent revisions, duplicates and retirements without mutating the original", () => {
  const first = saveOffer([], draft);
  const second = saveOffer(first, { ...draft, terms: { kind: "trial", days: 20, card: false } }, first[0]);
  const copy = saveOffer(second, { ...second[1]!, name: "Starter copy" });
  const last = parseLibrary(JSON.stringify(retireOffer(copy, second[1]!)));
  expect(currentOffers(last)).toEqual([copy[2]]);
  expect(last[0]?.terms).toEqual(draft.terms);
  expect(last[1]?.revision).toBe(2);
  expect(last[3]?.retired).toBe(true);
  expect(Object.isFrozen(last[0]?.terms)).toBe(true);
  expect(() => saveOffer(second, draft, first[0])).toThrow();
  expect(() => retireOffer(second, first[0]!)).toThrow();
});

it("rejects malformed, missing and stacked local revisions", () => {
  const first = saveOffer([], draft)[0]!;
  for (const bad of [{ ...first, revision: 2 }, { ...first, retired: true }, { ...first, plan: "vip" },
    { ...first, terms: { ...first.terms, cents: 250 } }, { ...first, name: " " }]) {
    expect(() => parseLibrary(JSON.stringify([bad]))).toThrow();
  }
  expect(parseLibrary(null)).toEqual([]);
  expect(() => parseLibrary("broken")).toThrow();
});

it("converts decimal prices to integer cents without rounding invalid input", () => {
  expect(moneyCents("1.01")).toBe(101);
  expect(moneyCents("9.9")).toBe(990);
  for (const s of ["-1", "1.111", "9e3", " ", "1,000"]) expect(() => moneyCents(s)).toThrow();
});

it("compares scheduled first-year payments without assigning a sale to a no-card trial", () => {
  const start = "2028-02-29";
  expect(firstYear(previewOffer("solo", start, "half"))).toEqual({ scheduled: 44100, difference: 14700 });
  expect(firstYear(previewOffer("solo", start, "intro3")).scheduled).toBe(100 + 9 * 4900);
  expect(firstYear(previewOffer("studio", start, "noCard30")).scheduled).toBe(0);
  expect(firstYear(previewOffer("studio", start, "trial30")).scheduled).toBe(11 * 9900);
  expect(firstYear(previewOffer("studio", start, "foundingStudio")).scheduled).toBe(12 * 6900);
});
