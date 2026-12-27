import { expect, it } from "vitest";
import { OFFERS, previewOffer, type OfferId } from "@/preview/offers/offer-preview";
import { PLANS } from "@/lib/subscriptions/plans";

const start = "2028-01-31";
it.each(Object.keys(OFFERS) as OfferId[])("previews %s with increasing calendar dates", id => {
  const selected = OFFERS[id];
  const plan = "plan" in selected ? selected.plan : "solo";
  const preview = previewOffer(plan, start, id);
  expect(preview.standard).toBe(PLANS[plan].unitAmount);
  expect(Object.isFrozen(preview)).toBe(true);
  expect(Object.isFrozen(preview.charges)).toBe(true);
  let last = "";
  for (const payment of preview.charges) {
    expect(payment.day > last).toBe(true);
    expect(payment.cents).toBeGreaterThan(0);
    expect(Object.isFrozen(payment)).toBe(true);
    last = payment.day;
  }
});
it("models one introductory payment separately from recurring revenue", () => {
  const r = previewOffer("studio", start, "intro3");
  expect(r).toMatchObject({ dueNow: 100, recurringAtStart: 0 });
  expect(r.charges.slice(1, 3)).toEqual([
    { day: "2028-04-30", cents: 9900, phase: "monthly" },
    { day: "2028-05-31", cents: 9900, phase: "monthly" },
  ]);
});
it("keeps the original billing day through leap February and six reduced payments", () => {
  const r = previewOffer("solo", start, "half");
  expect(r.recurringAtStart).toBe(2450);
  expect(r.charges[1]?.day).toBe("2028-02-29");
  expect(r.charges[2]?.day).toBe("2028-03-31");
  expect(r.charges.slice(0, 6).map(x => x.cents)).toEqual(Array(6).fill(2450));
  expect(r.charges[6]).toMatchObject({ day: "2028-07-31", cents: 4900 });
});
it("distinguishes a trial with a card from one requiring a fresh decision", () => {
  const trial = previewOffer("studio", "2027-03-01", "trial30");
  expect(trial).toMatchObject({ trialEnds: "2027-03-31", dueNow: 0, recurringAtStart: 0 });
  expect(trial.charges[0]).toMatchObject({ day: "2027-03-31", cents: 9900 });
  for (const id of ["noCard30", "noCard90", "complimentary", "demo"] as const) {
    expect(previewOffer("studio", start, id)).toMatchObject({ dueNow: 0, recurringAtStart: 0, charges: [], cardRequired: false });
  }
});
it("keeps founding prices and isolates later changes to input terms", () => {
  expect(previewOffer("solo", start, "foundingSolo").charges.every(c => c.cents === 2900)).toBe(true);
  expect(previewOffer("studio", start, "foundingStudio").charges.every(c => c.cents === 6900)).toBe(true);
  const terms = { kind: "fixed" as const, cents: 500, months: 1 };
  const r = previewOffer("studio", start, terms);
  terms.cents = 2000;
  expect(r.charges.slice(0, 2).map(c => c.cents)).toEqual([9400, 9900]);
});
it("refuses stacking, plan mismatch, invalid dates, non-integer money and unbounded terms", () => {
  expect(() => previewOffer("studio", start, "solo")).toThrow();
  expect(() => previewOffer("solo", "2027-02-29", "solo")).toThrow();
  const stacked = { kind: "percent" as const, percent: 50, months: 2, cents: 100 };
  expect(() => previewOffer("solo", start, stacked)).toThrow();
  expect(() => previewOffer("solo", start, { kind: "fixed", cents: 0.5, months: 1 })).toThrow();
  expect(() => previewOffer("solo", start, { kind: "intro", cents: 1, months: 999 })).toThrow();
  expect(() => previewOffer("solo", start, { kind: "percent", percent: 100, months: 6 })).toThrow();
});
