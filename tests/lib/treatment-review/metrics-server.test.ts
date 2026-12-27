import { afterEach, expect, it, vi } from "vitest";
import { weeklySnapshot } from "@/lib/treatment-review/metrics-server";
import { isMetricsFounder } from "@/lib/treatment-review/founder-access";

const id = "de123456-0000-0000-0000-000000000001";
const config = [{ id, plan: "paid", currency: "USD", monthlyCents: 4900 }];
const now = Date.parse("2026-12-27T02:00:00Z");
const completion = (time: string) => ({ studio_id: id, chart_completed_at: time });
afterEach(() => vi.unstubAllEnvs());

it("requires explicit enablement and a valid founder list", () => {
  vi.stubEnv("HONE_METRICS_FOUNDER_IDS", id);
  vi.stubEnv("NEXT_PUBLIC_HONE_TREATMENT_REVIEW", "0");
  expect(isMetricsFounder(id)).toBe(false);
  vi.stubEnv("NEXT_PUBLIC_HONE_TREATMENT_REVIEW", "1");
  expect(isMetricsFounder(id)).toBe(true);
  expect(isMetricsFounder("someone-else")).toBe(false);
  vi.stubEnv("HONE_METRICS_FOUNDER_IDS", id + ",bad");
  expect(isMetricsFounder(id)).toBe(false);
});

it("refuses malformed and duplicate cohorts before reading", async () => {
  const read = vi.fn();
  for (const invalid of [[], [...config, ...config], [{ id, plan: "test" }], [{id, plan: "paid"}], [{...config[0], currency: "EUR"}], [{ id: "bad", plan: "free" }]]) {
    await expect(weeklySnapshot(JSON.stringify(invalid), now, read)).rejects.toThrow();
  }
  expect(read).not.toHaveBeenCalled();
});

it("partitions adjacent complete UTC weeks, without returning studio identifiers", async () => {
  const data = [completion("2026-12-13T00:00Z"), completion("2026-12-20T00:00Z"), completion("2026-12-26T23:59Z")];
  const read = vi.fn(async () => ({ data, count: 3, error: null }));
  const result = await weeklySnapshot(JSON.stringify(config), now, read);
  expect(read).toHaveBeenCalledWith([id], "2026-12-13T00:00:00.000Z", "2026-12-27T00:00:00.000Z");
  expect(result.totals).toMatchObject({ retentionPercent: 100, charts: 2, mrrCents: { USD: 4900 } });
  expect(JSON.stringify(result)).not.toContain(id);
});

it("rejects failed, truncated, foreign or out-of-window reads", async () => {
  const row = completion("2026-12-20T00:00Z");
  for (const response of [
    { data: [], error: true, count: 0 },
    { data: [], error: null, count: 5 },
    { data: [{ ...row, studio_id: "other" }], error: null, count: 1 },
    { data: [completion("2026-12-27T00:00Z")], error: null, count: 1 },
  ]) {
    await expect(weeklySnapshot(JSON.stringify(config), now, async () => response)).rejects.toThrow();
  }
});
