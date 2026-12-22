import { describe, expect, it } from "vitest";

import { comparedLabels } from "@/lib/practice-finance/format";
import { comparisonFor, periodFor, previousPeriod, sameLastYear, type PeriodPreset } from "@/lib/practice-finance/period";

const on = (preset: PeriodPreset, today: string, custom?: { start: string; end: string }) => comparisonFor(periodFor(preset, today, custom), today, preset);

describe("which dates a running period is compared with", () => {
  it.each([
    ["this-month", "2026-12-10", "2026-12-01", "2026-11-01", "2026-11-10"],
    ["this-month", "2026-12-01", "2026-12-01", "2026-11-01", "2026-11-01"],
    ["this-month", "2027-01-15", "2027-01-01", "2026-12-01", "2026-12-15"],
    ["this-month", "2027-03-30", "2027-03-01", "2027-02-01", "2027-02-28"],
    ["this-quarter", "2026-11-10", "2026-10-01", "2026-07-01", "2026-08-10"],
    ["this-quarter", "2026-11-30", "2026-10-01", "2026-07-01", "2026-08-30"],
    ["this-year", "2026-12-10", "2026-01-01", "2025-01-01", "2025-12-10"],
    ["this-year", "2028-03-01", "2028-01-01", "2027-01-01", "2027-03-02"],
  ] as const)("%s on %s: from %s against %s to %s", (preset, today, start, from, to) => {
    expect(on(preset, today)).toMatchObject({ current: { start, end: today }, previous: { start: from, end: to } });
  });

  it("the same dates a year before stop on the same day", () => {
    expect(on("this-month", "2026-12-10").lastYear).toEqual({ start: "2025-12-01", end: "2025-12-10" });
    expect(on("this-month", "2028-02-29").lastYear).toEqual({ start: "2027-02-01", end: "2027-02-28" });
  });

  it.each([["last-month", "2026-12-10"], ["last-quarter", "2026-12-10"], ["last-year", "2026-12-10"], ["this-month", "2026-12-31"], ["this-quarter", "2026-12-31"], ["this-year", "2026-12-31"]] as const)("a finished period is compared as it always was: %s on %s", (preset, today) => {
    const period = periodFor(preset, today);
    expect(on(preset, today)).toEqual({ current: period, previous: previousPeriod(period), lastYear: sameLastYear(period) });
  });

  it("chosen dates follow the same rule, and dates that have not started are not compared", () => {
    const past = { start: "2026-11-05", end: "2026-11-14" }, running = { start: "2026-12-01", end: "2026-12-20" }, ahead = { start: "2026-12-20", end: "2026-12-31" };
    expect(on("custom", "2026-12-10", past)).toEqual({ current: past, previous: { start: "2026-10-26", end: "2026-11-04" }, lastYear: sameLastYear(past) });
    expect(on("custom", "2026-12-10", running)).toMatchObject({ current: { start: "2026-12-01", end: "2026-12-10" }, previous: { start: "2026-11-11", end: "2026-11-20" } });
    expect(on("custom", "2026-12-10", ahead)).toEqual({ current: ahead, previous: null, lastYear: null });
  });
});

it("the dates on the page carry a year only when the two sides are in different years", () => {
  expect(comparedLabels({ start: "2026-12-01", end: "2026-12-10" }, { start: "2026-11-01", end: "2026-11-10" })).toEqual(["Dec 1 to 10", "Nov 1 to 10"]);
  expect(comparedLabels({ start: "2027-01-01", end: "2027-01-15" }, { start: "2026-12-01", end: "2026-12-15" })).toEqual(["Jan 1 to 15, 2027", "Dec 1 to 15, 2026"]);
  expect(comparedLabels({ start: "2027-01-10", end: "2027-01-20" }, { start: "2026-12-30", end: "2027-01-09" })).toEqual(["Jan 10 to 20, 2027", "Dec 30, 2026 to Jan 9, 2027"]);
});
