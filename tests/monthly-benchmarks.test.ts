import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { lastClosedMonth, networkRates, studioTotals } from "../lib/business-analytics/benchmarks/report";
import { BenchmarkPanel } from "../app/(app)/financials/analytics/benchmarks/panel";
import BenchmarksPage from "../app/(app)/financials/analytics/benchmarks/page";

const mocks = vi.hoisted(() => ({ identity: vi.fn(), client: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: mocks.identity }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.client }));
vi.mock("next/navigation", () => ({ notFound() { throw new Error("404"); } }));
vi.mock("../app/(app)/financials/analytics/analytics-tabs", () => ({ Tabs: () => null }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.resetAllMocks();
});

const sample = { version: 1, month: "2026-03", completed: 80, cancelled: 15, no_show: 5 };

describe("monthly studio comparison", () => {
  it("uses studio-local boundaries across DST and New Year", () => {
    expect(lastClosedMonth(new Date("2026-04-01T04:00Z"), "America/Toronto")).toMatchObject({
      month: "2026-03", from: "2026-03-01T05:00:00.000Z", until: "2026-04-01T04:00:00.000Z",
    });
    expect(lastClosedMonth(new Date("2027-01-01T02:00Z"), "America/Toronto").month).toBe("2026-11");
    expect(lastClosedMonth(new Date("2027-01-01T05:00Z"), "America/Toronto").month).toBe("2026-12");
  });

  it("rejects unrounded, out-of-period, malformed and identifying snapshots", () => {
    for (const patch of [{ completed: 81 }, { no_show: -5 }, { cancelled: 105 }, { version: 2 },
      { studio_id: "other" }, { month: "2025-12" }, { no_show: null }]) {
      expect(networkRates(JSON.stringify({ ...sample, ...patch }), sample.month)).toBeNull();
    }
    for (const raw of [undefined, "oops", "null", "[]"]) expect(networkRates(raw, sample.month)).toBeNull();
  });

  it("withholds incomplete or unexpected local reads", () => {
    expect(studioTotals(1, null, 0)).toBeNull();
    expect(studioTotals(1, 0, -1)).toBeNull();
    expect(studioTotals(null, 0, 0)).toBeNull();
  });

  it("disables the route before any user or database lookup", async () => {
    vi.stubEnv("HONE_BENCHMARKS_ENABLED", "false");
    await expect(BenchmarksPage()).rejects.toThrow("404");
    expect(mocks.identity).not.toHaveBeenCalled();
  });

  it.each(["practitioner", "receptionist"])("denies %s before reading appointments", async role => {
    vi.stubEnv("HONE_BENCHMARKS_ENABLED", "true");
    mocks.identity.mockResolvedValue({ practitioner: { role } });
    await expect(BenchmarksPage()).rejects.toThrow("404");
    expect(mocks.client).not.toHaveBeenCalled();
  });

  it("queries only the signed-in studio and shows percentage point differences", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-16T15:00Z"));
    vi.stubEnv("HONE_BENCHMARKS_ENABLED", "true");
    vi.stubEnv("HONE_BENCHMARKS_SNAPSHOT", JSON.stringify(sample));
    mocks.identity.mockResolvedValue({ practitioner: { role: "owner" }, studio: { id: "own", timezone: "America/Toronto" } });
    const chain = {
      from: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), eq: vi.fn(function (this: unknown, key: string, value: string) {
        return key === "status" ? { count: value === "completed" ? 2000 : 1000 } : this;
      }),
      gte: vi.fn().mockReturnThis(), lt: vi.fn().mockReturnThis(),
    };
    mocks.client.mockResolvedValue(chain);
    const html = renderToStaticMarkup(await BenchmarksPage());
    expect(chain.from).toHaveBeenCalledWith("appointments");
    expect(chain.select).toHaveBeenCalledWith("id", { count: "exact", head: true });
    expect(chain.eq).toHaveBeenCalledWith("studio_id", "own");
    expect(chain.eq.mock.calls.filter(([key]) => key === "status").map(([, value]) => value))
      .toEqual(["completed", "cancelled", "no_show"]);
    expect(html).toContain("4,000");
    expect(html).toContain("30 percentage points below median");
    expect(html).toContain("10 percentage points above median");
    expect(html).toContain("20 percentage points above median");
  });

  it("distinguishes zero activity, failed reads and unavailable comparisons", () => {
    const render = (studio: ReturnType<typeof studioTotals>) => renderToStaticMarkup(createElement(
      BenchmarkPanel, { report: { label: "March 2026", studio, network: null } },
    ));
    expect(render(null)).toContain('role="alert"');
    expect(render(studioTotals(0, 0, 0))).toContain("No completed appointments");
    const ownOnly = render(studioTotals(1, 0, 0));
    expect(ownOnly).toContain("No network comparison");
    expect(ownOnly).not.toContain("below median");
  });
});
