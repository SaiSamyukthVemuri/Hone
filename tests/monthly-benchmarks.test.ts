import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { lastClosedMonth, networkRates, studioTotals } from "../lib/business-analytics/benchmarks/report";
import { BenchmarkPanel } from "../app/(app)/financials/analytics/benchmarks/panel";
import { changeBenchmarkParticipation } from "../app/(app)/financials/analytics/benchmarks/actions";
import { GET } from "../app/api/cron/monthly-benchmarks/route";
import BenchmarksPage from "../app/(app)/financials/analytics/benchmarks/page";

const mocks = vi.hoisted(() => ({ identity: vi.fn(), client: vi.fn(), admin: vi.fn(), refresh: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: mocks.identity }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.client }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: mocks.admin }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.refresh }));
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
    mocks.identity.mockResolvedValue({ practitioner: { role: "owner" }, studio: { id: "own", name: "Test", timezone: "America/Toronto" } });
    const rpc = vi.fn().mockResolvedValue({ data: {
      enabled: true, joined: true, revision: 1, month: sample.month, network: sample,
      completed: 2000, cancelled: 1000, no_show: 1000,
    } });
    mocks.client.mockResolvedValue({ rpc });
    const html = renderToStaticMarkup(await BenchmarksPage());
    expect(rpc).toHaveBeenCalledWith("read_studio_benchmarks", { p_studio: "own" });
    expect(html).toContain("Opt out of benchmarks");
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

describe("owner participation changes", () => {
  function form(decision: string) {
    const payload = new FormData();
    payload.set("decision", decision);
    return payload;
  }

  function owner() {
    vi.stubEnv("HONE_BENCHMARKS_ENABLED", "true");
    mocks.identity.mockResolvedValue({ practitioner: { role: "owner" }, studio: { id: "own" } });
  }

  it("refuses a changed studio, an unchecked agreement or a practitioner before writing", async () => {
    owner();
    expect(await changeBenchmarkParticipation("other", 1, "", form("leave"))).toContain("Refresh");
    expect(await changeBenchmarkParticipation("own", 0, "", form("join"))).toContain("Confirm");
    mocks.identity.mockResolvedValue({ practitioner: { role: "practitioner" }, studio: { id: "own" } });
    expect(await changeBenchmarkParticipation("own", 1, "", form("leave"))).toContain("owner");
    expect(mocks.client).not.toHaveBeenCalled();
  });

  it.each(["join", "leave"])("saves explicit %s only after database confirmation", async decision => {
    owner();
    const rpc = vi.fn().mockResolvedValue({ data: 3 });
    mocks.client.mockResolvedValue({ rpc });
    const payload = form(decision);
    if (decision === "join") payload.set("agree", "v1");
    expect(await changeBenchmarkParticipation("own", 2, "", payload)).toBe("");
    expect(rpc).toHaveBeenCalledWith("set_benchmark_participation", {
      p_studio: "own", p_revision: 2, p_notice: 1, p_join: decision === "join",
    });
    expect(mocks.refresh).toHaveBeenCalledWith("/financials/analytics/benchmarks");
  });

  it("requires a fresh decision if a second owner has already changed the setting", async () => {
    owner();
    mocks.client.mockResolvedValue({ rpc: vi.fn().mockResolvedValue({ error: { code: "40001" } }) });
    expect(await changeBenchmarkParticipation("own", 1, "", form("leave"))).toContain("Refresh");
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});

describe("monthly publisher", () => {
  const request = () => new Request("http://localhost/api/cron/monthly-benchmarks?studio=ignored", {
    headers: { authorization: "Bearer synthetic-test" },
  });

  it("refuses unauthenticated calls and skips disabled deployments before privileged reads", async () => {
    vi.stubEnv("CRON_SECRET", "other");
    expect((await GET(request())).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "synthetic-test");
    vi.stubEnv("HONE_BENCHMARKS_ENABLED", "false");
    expect(await (await GET(request())).json()).toEqual({ status: "disabled" });
    expect(mocks.admin).not.toHaveBeenCalled();
  });

  it("accepts no cohort parameters and returns no database details on failure", async () => {
    vi.stubEnv("CRON_SECRET", "synthetic-test");
    vi.stubEnv("HONE_BENCHMARKS_ENABLED", "true");
    const rpc = vi.fn().mockResolvedValueOnce({ data: "published" })
      .mockResolvedValueOnce({ error: { message: "private" } });
    mocks.admin.mockReturnValue({ rpc });
    expect(await (await GET(request())).json()).toEqual({ status: "published" });
    expect(rpc).toHaveBeenCalledWith("publish_monthly_benchmarks");
    const failed = await GET(request());
    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual({ ok: false });
  });
});
