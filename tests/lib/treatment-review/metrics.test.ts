import { describe, expect, it } from "vitest";
import { demoStudios, founderMetrics, type StudioWeek } from "@/lib/treatment-review/metrics";

const sample: StudioWeek = demoStudios[0];

describe("founder metrics", () => {
  it("includes lost studios in the prior denominator and excludes new studios from its numerator", () => {
    expect(founderMetrics(demoStudios)).toEqual({
      paidStudios: 2, freeStudios: 1, mrrCents: { USD: 14800, CAD: 0 },
      weeklyChartingStudios: 3, weeklyPaidChartingStudios: 2, retainedStudios: 2,
      previousChartingStudios: 3, retentionPercent: 67, charts: 14, timedCharts: 12,
      medianChartSeconds: 57.5,
    });
  });

  it("excludes staff and tests even with active subscriptions", () => {
    expect(founderMetrics([
      { ...sample, cohort: "test" },
      { ...sample, studioKey: "staff", cohort: "internal" },
    ])).toEqual(founderMetrics([]));
  });

  it("keeps currencies separate and returns only aggregate values", () => {
    const result = founderMetrics([sample, {
      ...sample, studioKey: "private-key", subscription: { state: "paid", currency: "CAD", monthlyCents: 200 },
      charts: 0, timedSeconds: [],
    }]);
    expect(result.mrrCents).toEqual({ USD: 4900, CAD: 200 });
    expect(result.retentionPercent).toBe(50);
    expect(JSON.stringify(result)).not.toContain("private-key");
  });

  it("distinguishes missing observations from zero retention", () => {
    expect(founderMetrics([])).toMatchObject({ retentionPercent: null, medianChartSeconds: null });
    expect(founderMetrics([{ ...sample, charts: 0, timedSeconds: [] }])).toMatchObject({
      retentionPercent: 0, medianChartSeconds: null, paidStudios: 1,
    });
  });

  it("computes an observed chart median without mutating the input", () => {
    const timedSeconds = Object.freeze([110, 20, 70]);
    expect(founderMetrics([{ ...sample, timedSeconds }]).medianChartSeconds).toBe(70);
  });

  it("refuses duplicate studios and invalid amounts or counts", () => {
    expect(() => founderMetrics([sample, sample])).toThrow();
    for (const n of [-1, NaN, 1.5, Infinity]) {
      expect(() => founderMetrics([{ ...sample, previousCharts: n }])).toThrow();
      expect(() => founderMetrics([{ ...sample, subscription: { state: "paid", currency: "USD", monthlyCents: n } }])).toThrow();
    }
  });

  it("rejects excess or malformed time samples", () => {
    for (const timedSeconds of [[1, 2], [0], [Number.NaN], [-1], [Infinity]]) {
      expect(() => founderMetrics([{ ...sample, charts: 1, timedSeconds }])).toThrow();
    }
  });
});
