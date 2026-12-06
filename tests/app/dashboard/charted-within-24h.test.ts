import { describe, expect, it } from "vitest";
import {
  summarizeChartedWithin24h,
  CHARTED_WINDOW_DAYS,
  CHARTED_WITHIN_MS,
} from "@/lib/dashboard/practice-metrics";
const ENDS = "2026-06-10T17:00:00.000Z";
function row(offsetHours: number | null) {
  return {
    endsAt: ENDS,
    firstChartedAt:
      offsetHours === null
        ? null
        : new Date(
            new Date(ENDS).getTime() + offsetHours * 60 * 60 * 1000,
          ).toISOString(),
  };
}
describe("summarizeChartedWithin24h (pure)", () => {
  it("all recent completed sessions charted within 24h", () => {
    expect(
      summarizeChartedWithin24h([row(1), row(12), row(23.9)]),
    ).toEqual({ completedCount: 3, chartedWithin24hCount: 3 });
  });
  it("charting after 24h counts in the denominator only", () => {
    expect(summarizeChartedWithin24h([row(2), row(30), row(48)])).toEqual({
      completedCount: 3,
      chartedWithin24hCount: 1,
    });
  });
  it("exactly 24h counts as within (inclusive boundary)", () => {
    expect(summarizeChartedWithin24h([row(24)])).toEqual({
      completedCount: 1,
      chartedWithin24hCount: 1,
    });
    expect(summarizeChartedWithin24h([row(24.01)])).toEqual({
      completedCount: 1,
      chartedWithin24hCount: 0,
    });
  });
  it("charting BEFORE the appointment ended still counts (charted during the visit)", () => {
    expect(summarizeChartedWithin24h([row(-0.5)])).toEqual({
      completedCount: 1,
      chartedWithin24hCount: 1,
    });
  });
  it("no charting artifact means not charted", () => {
    expect(summarizeChartedWithin24h([row(null), row(3)])).toEqual({
      completedCount: 2,
      chartedWithin24hCount: 1,
    });
  });
  it("zero recent completed sessions", () => {
    expect(summarizeChartedWithin24h([])).toEqual({
      completedCount: 0,
      chartedWithin24hCount: 0,
    });
  });
  it("unparseable timestamps are not counted as charted", () => {
    expect(
      summarizeChartedWithin24h([
        { endsAt: "not a date", firstChartedAt: "2026-06-10T18:00:00Z" },
      ]),
    ).toEqual({ completedCount: 1, chartedWithin24hCount: 0 });
  });
  it("window/threshold constants are the documented v1 values", () => {
    expect(CHARTED_WINDOW_DAYS).toBe(7);
    expect(CHARTED_WITHIN_MS).toBe(24 * 60 * 60 * 1000);
  });
});
