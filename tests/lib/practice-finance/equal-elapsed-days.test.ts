import { describe, expect, it } from "vitest";

import { resolvePeriod } from "@/lib/business-analytics/period";
import { rangeText } from "@/lib/practice-finance/format";
import { buildOverview, type OverviewInput } from "@/lib/practice-finance/overview";
import { addDaysIso, comparisonFor, periodFor, type PeriodPreset } from "@/lib/practice-finance/period";
import { sumEntries, type RevenueBook, type RevenueEntry } from "@/lib/practice-finance/revenue";

import { expense } from "./fixtures";

const paid = (date: string, cents: number): RevenueEntry => ({ date, practitioner: "Avery", grossCollectedCents: cents, refundsCents: 0, netCollectedCents: cents, waivedCents: 0, unresolvedCount: 0, treatmentMinutes: 60, taxCollectedCents: null });
const book = (entries: RevenueEntry[], months: string[]): RevenueBook => ({ entries, months: months.map((month) => ({ month, status: "exact" as const, totals: sumEntries(entries.filter((e) => e.date.startsWith(month))) })) });
const compare = (preset: PeriodPreset, today: string, custom?: { start: string; end: string }) => comparisonFor(preset, periodFor(preset, today, custom), today);

describe("an unfinished period is compared with the same elapsed days", () => {
  it.each([
    ["this-month", "2026-12-24", ["2026-12-01", "2026-12-24"], ["2026-11-01", "2026-11-24"], ["2025-12-01", "2025-12-24"]],
    ["this-quarter", "2026-11-10", ["2026-10-01", "2026-11-10"], ["2026-07-01", "2026-08-10"], ["2025-10-01", "2025-11-10"]],
    ["this-year", "2026-11-10", ["2026-01-01", "2026-11-10"], ["2025-01-01", "2025-11-10"], ["2025-01-01", "2025-11-10"]],
    ["this-month", "2027-03-30", ["2027-03-01", "2027-03-30"], ["2027-02-01", "2027-02-28"], ["2026-03-01", "2026-03-30"]],
    ["this-quarter", "2026-01-05", ["2026-01-01", "2026-01-05"], ["2025-10-01", "2025-10-05"], ["2025-01-01", "2025-01-05"]],
  ] as const)("%s on %s", (preset, today, current, previous, lastYear) => {
    const p = ([start, end]: readonly [string, string]) => ({ start, end });
    expect(compare(preset, today)).toEqual({ current: p(current), previous: p(previous), lastYear: p(lastYear) });
  });

  it("follows the same rule when the owner picks the running month or a part of it by date", () => {
    expect(compare("custom", "2026-12-24", { start: "2026-12-01", end: "2026-12-31" })).toEqual(compare("this-month", "2026-12-24"));
    expect(compare("custom", "2026-12-24", { start: "2026-12-10", end: "2026-12-31" })).toMatchObject({ current: { start: "2026-12-10", end: "2026-12-24" }, previous: { start: "2026-11-25", end: "2026-12-09" } });
  });

  it("leaves finished periods as they are, and has nothing to compare before a period starts", () => {
    expect(compare("last-month", "2026-12-24")).toEqual({ current: { start: "2026-11-01", end: "2026-11-30" }, previous: { start: "2026-10-01", end: "2026-10-31" }, lastYear: { start: "2025-11-01", end: "2025-11-30" } });
    expect(compare("last-quarter", "2026-12-24")).toMatchObject({ previous: { start: "2026-04-01", end: "2026-06-30" } });
    expect(compare("custom", "2026-12-24", { start: "2026-11-10", end: "2026-11-19" })).toMatchObject({ previous: { start: "2026-10-31", end: "2026-11-09" } });
    expect(compare("custom", "2026-12-24", { start: "2026-12-26", end: "2026-12-31" })).toBeNull();
  });

  it("uses the days Analytics uses, on every day of three years with a leap year", () => {
    for (let today = "2027-01-01"; today <= "2029-12-31"; today = addDaysIso(today, 1)) {
      for (const [preset, kind] of [["this-month", "month_to_date"], ["this-year", "year_to_date"]] as const) {
        const analytics = resolvePeriod({ kind, today });
        if (!analytics.ok) throw new Error(analytics.error);
        const { current, comparison } = analytics.period;
        expect(compare(preset, today), `${preset} ${today}`).toMatchObject({ current: { start: current.startLocal, end: current.lastLocal }, previous: { start: comparison.startLocal, end: comparison.lastLocal } });
      }
    }
  });
});

describe("the Books overview on 24 December", () => {
  const today = "2026-12-24";
  const revenue = book([
    paid("2025-12-10", 500000), paid("2025-12-28", 300000),
    paid("2026-11-05", 607300), paid("2026-11-28", 193300), paid("2026-12-10", 747000),
  ], ["2025-12", "2026-11", "2026-12"]);
  const rent = (incurredOn: string, totalCents: number) => expense({ incurredOn, categoryKey: "rent", totalCents, taxCents: 0, taxRecoverable: false });
  const input: OverviewInput = { currency: "CAD", period: periodFor("this-month", today), asOf: { preset: "this-month", todayLocal: today }, revenue, expenses: [rent("2026-12-02", 100000), rent("2026-11-02", 100000), rent("2026-11-29", 50000)], trendMonths: ["2026-11", "2026-12"] };
  const ok = (over: Partial<OverviewInput> = {}) => {
    const o = buildOverview({ ...input, ...over });
    if (!o.ok) throw new Error(o.reason);
    return o;
  };

  it("$7,470 against $6,073 by 24 November is up 23.0%, not down 6.7% on the whole of November", () => {
    const o = ok();
    expect(o.current.netRevenueCents).toBe(747000);
    expect(o.previous?.netRevenueCents).toBe(607300);
    expect([o.revenueChangeBp, o.expensesChangeBp, o.revenueYoyBp]).toEqual([2300, 0, 4940]);
  });

  it("money dated later in the month stays in the total and out of the comparison", () => {
    const o = ok({ revenue: { ...revenue, entries: [...revenue.entries, paid("2026-12-29", 100000)] } });
    expect(o.current.netRevenueCents).toBe(847000);
    expect(o.revenueChangeBp).toBe(2300);
  });

  it("gives the same-day figures beside last year's, and says how much the running month's bar holds beyond them", () => {
    const o = ok({ revenue: { ...revenue, entries: [...revenue.entries, paid("2026-12-29", 100000)] } });
    expect(o.elapsed).toMatchObject({ start: "2026-12-01", end: today, netRevenueCents: 747000 });
    expect(o.lastYear).toMatchObject({ end: "2025-12-24", netRevenueCents: 500000 });
    expect(o.trend.map((t) => [t.revenueCents, t.later])).toEqual([[800600, null], [847000, { after: today, cents: 100000 }]]);
    expect(ok().trend.map((t) => t.later)).toEqual([null, null]);
  });

  it("counts later money on the bar's own basis: tax included when a payment has no recorded tax, taken off when all have it", () => {
    const later = { ...paid("2026-12-29", 113000), taxCollectedCents: 13000 };
    expect(ok({ revenue: { ...revenue, entries: [...revenue.entries, later] } }).trend[1]).toMatchObject({ revenueCents: 860000, later: { cents: 113000 } });
    const taxed = revenue.entries.map((e) => ({ ...e, taxCollectedCents: 0 }));
    expect(ok({ revenue: { ...revenue, entries: [...taxed, later] } }).trend[1]).toMatchObject({ revenueCents: 847000, later: { cents: 100000 } });
  });

  it("the year-over-year chart holds the running month to the same days and leaves finished months whole", () => {
    expect(ok().trend.map((t) => t.lastYearRevenueCents)).toEqual([null, 500000]);
    const later = ok({ asOf: { preset: "last-month", todayLocal: "2027-01-05" }, period: periodFor("last-month", "2027-01-05") });
    expect(later.trend[1]?.lastYearRevenueCents).toBe(800000);
    expect(later.revenueChangeBp).toBe(-669);
  });

  it("hides last year and says which month is the reason when a month is only known as a whole", () => {
    const wholeOnly = (month: string) => ({ months: revenue.months.map((m) => (m.month === month ? { ...m, status: "month_only" as const } : m)), entries: revenue.entries.filter((e) => !e.date.startsWith(month)) });
    const running = ok({ revenue: wholeOnly("2026-12") });
    expect(running.current.netRevenueCents).toBe(747000);
    expect(running).toMatchObject({ elapsed: null, lastYear: null, revenueYoyBp: null, knownWholeOnly: ["2026-12"] });
    expect(running.trend[1]).toMatchObject({ revenueCents: 747000, lastYearRevenueCents: 500000, later: { after: today, cents: null } });
    expect(ok({ revenue: wholeOnly("2025-12") })).toMatchObject({ lastYear: null, knownWholeOnly: ["2025-12"] });
    expect(ok().knownWholeOnly).toEqual([]);
  });

  it("hides last year when the days so far and the whole month have different tax bases", () => {
    const entries = [...revenue.entries.map((e) => ({ ...e, taxCollectedCents: e.date.startsWith("2026-12") ? 0 : null })), paid("2026-12-29", 100000)];
    expect(ok({ revenue: { ...revenue, entries } })).toMatchObject({ elapsed: null, lastYear: null, revenueYoyBp: null });
  });

  it("compares with a month that had no money, which has no tax basis of its own", () => {
    const without = (...months: string[]) => ({ ...revenue, entries: revenue.entries.filter((e) => !months.some((m) => e.date.startsWith(m))) });
    const o = ok({ revenue: without("2026-11", "2025-12") });
    expect(o.current.bottomLineKind).toBe("cash_surplus_tax_inclusive");
    expect(o.previous).toMatchObject({ end: "2026-11-24", netRevenueCents: 0 });
    expect(o.lastYear).toMatchObject({ end: "2025-12-24", netRevenueCents: 0 });
    expect([o.revenueChangeBp, o.expensesChangeBp, o.bottomLineChangeBp, o.revenueYoyBp]).toEqual([null, 0, 74700, null]);
    const allLater = ok({ revenue: { ...revenue, entries: [...without("2026-12").entries, paid("2026-12-29", 100000)] } });
    expect(allLater.elapsed).toMatchObject({ end: today, netRevenueCents: 0 });
    expect([allLater.revenueChangeBp, allLater.revenueYoyBp]).toEqual([-10000, -10000]);
  });

  it("still hides a month whose money is on the other tax basis", () => {
    const entries = revenue.entries.map((e) => ({ ...e, taxCollectedCents: e.date.startsWith("2026-11") ? 0 : null }));
    expect(ok({ revenue: { ...revenue, entries } })).toMatchObject({ previous: null, revenueChangeBp: null });
  });

  it("gives no percentage when the earlier month has only a whole-month figure", () => {
    const months = revenue.months.map((m) => (m.month === "2026-11" ? { ...m, status: "month_only" as const } : m));
    const o = ok({ revenue: { months, entries: revenue.entries.filter((e) => !e.date.startsWith("2026-11")) } });
    expect([o.previous, o.revenueChangeBp]).toEqual([null, null]);
  });
});

it("writes a date range in the fewest words", () => {
  expect(rangeText({ start: "2026-12-01", end: "2026-12-24" })).toBe("Dec 1 to 24, 2026");
  expect(rangeText({ start: "2026-10-01", end: "2026-11-10" })).toBe("Oct 1 to Nov 10, 2026");
  expect(rangeText({ start: "2025-12-15", end: "2026-01-10" })).toBe("Dec 15, 2025 to Jan 10, 2026");
  expect(rangeText({ start: "2026-12-01", end: "2026-12-01" })).toBe("Dec 1, 2026");
});
