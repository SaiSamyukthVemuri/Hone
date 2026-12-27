import { describe, expect, it } from "vitest";
import { chartForStart, chartsForToday, liveVisitCharts, modalitiesWithoutChart, separateChartPerTreatment, type TodayChartRow } from "@/lib/sessions/visit-charts";

const chart = (id: string, modality: "electrolysis" | "laser", hour: number, more: Partial<TodayChartRow> = {}): TodayChartRow => ({
  id, modality, appointment_id: "visit", started_at: `2026-12-27T${String(hour).padStart(2, "0")}:00:00.000Z`, deleted_at: null, record_status: "draft", ...more,
});
const E = chart("e", "electrolysis", 9), L = chart("l", "laser", 10);

describe("which chart a start opens", () => {
  it("one chart for each visit: any live chart, the newest first, and nothing more to start", () => {
    const live = liveVisitCharts([E, L]);
    expect(chartForStart(live, "electrolysis", false)?.id).toBe("l");
    expect(chartForStart(live, "laser", false)?.id).toBe("l");
    expect(modalitiesWithoutChart(liveVisitCharts([E]), false)).toEqual([]);
    expect(modalitiesWithoutChart([], false)).toEqual(["electrolysis", "laser"]);
  });
  it("one chart for each treatment: only a chart of that treatment, and the other one can be started", () => {
    expect(chartForStart(liveVisitCharts([E]), "electrolysis", true)?.id).toBe("e");
    expect(chartForStart(liveVisitCharts([E]), "laser", true)).toBeNull();
    expect(modalitiesWithoutChart(liveVisitCharts([E]), true)).toEqual(["laser"]);
    expect(modalitiesWithoutChart(liveVisitCharts([E, L]), true)).toEqual([]);
  });
  it("a deleted or voided chart does not count", () => {
    const gone = [chart("d", "laser", 11, { deleted_at: "2026-12-27T12:00:00Z" }), chart("v", "laser", 12, { record_status: "void" })];
    expect(liveVisitCharts([E, ...gone]).map((c) => c.id)).toEqual(["e"]);
  });
  it("without the column of 0708 the visit has one chart", () => {
    expect(separateChartPerTreatment({})).toBe(false);
    expect(separateChartPerTreatment({ separate_chart_per_treatment: true })).toBe(true);
  });
});

describe("the visit's row in Today", () => {
  const row = (charts: TodayChartRow[], blocks: string[] = []) => chartsForToday(charts, blocks.map((session_id) => ({ session_id }))).get("visit");
  it("a filled laser chart is charted", () => {
    expect(row([{ ...L, laser_entries: [{ deleted_at: null }] }])).toEqual({ sessionId: "l", hasChartedArea: true });
    expect(row([{ ...L, laser_entries: [{ deleted_at: "2026-12-27T12:00:00Z" }] }])).toEqual({ sessionId: "l", hasChartedArea: false });
  });
  it("one filled chart is enough, whichever is newer; with both filled the newest opens", () => {
    const laser = { ...L, laser_entries: [{ deleted_at: null }] };
    expect(row([E, laser])).toEqual({ sessionId: "l", hasChartedArea: true });
    expect(row([L, E], ["e"])).toEqual({ sessionId: "e", hasChartedArea: true });
    for (const charts of [[E, laser], [laser, E]]) expect(row(charts, ["e"])).toEqual({ sessionId: "l", hasChartedArea: true });
  });
  it("a visit whose only chart is voided has none", () => {
    expect(row([chart("v", "laser", 9, { record_status: "void" })])).toBeUndefined();
  });
});
