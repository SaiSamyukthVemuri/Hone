import { groupBlocksBySession, hasChartedContent, orderByRecency, type ChartedSessionCandidate } from "@/lib/sessions/charted-session";
import type { Modality, Studio } from "@/lib/types/database";

export type VisitChart = {
  id: string;
  started_at: string;
  modality: Modality;
  deleted_at?: string | null;
  record_status?: string | null;
};

const MODALITIES: readonly Modality[] = ["electrolysis", "laser"];

export const chartName = (modality: Modality) => (modality === "laser" ? "a laser chart" : "an electrolysis chart");

// Constraint: until 0708 is applied the column is absent, and one chart per visit is the rule.
export function separateChartPerTreatment(studio: Pick<Studio, "separate_chart_per_treatment">): boolean {
  return studio.separate_chart_per_treatment === true;
}

export function liveVisitCharts<T extends VisitChart>(charts: ReadonlyArray<T> | null | undefined): T[] {
  return orderByRecency((charts ?? []).filter((c) => c.deleted_at == null && c.record_status !== "void"));
}

// Constraint: 0708 decides under the visit's lock; this shows its answer beforehand.
export function chartForStart<T extends VisitChart>(live: ReadonlyArray<T>, modality: Modality, perTreatment: boolean): T | null {
  return (perTreatment ? live.find((c) => c.modality === modality) : live[0]) ?? null;
}

export function modalitiesWithoutChart(live: ReadonlyArray<VisitChart>, perTreatment: boolean): Modality[] {
  return MODALITIES.filter((modality) => !chartForStart(live, modality, perTreatment));
}

export type TodayChartRow = VisitChart & ChartedSessionCandidate & { appointment_id: string };

// Constraint: a filled chart wins over an empty one, so Today and the missing-records list agree.
export function chartsForToday(
  charts: ReadonlyArray<TodayChartRow>,
  liveBlocks: ReadonlyArray<{ session_id: string }>,
): Map<string, { sessionId: string; hasChartedArea: boolean }> {
  const blocks = groupBlocksBySession(liveBlocks.map(({ session_id }) => ({ session_id, deleted_at: null })));
  const out = new Map<string, { sessionId: string; hasChartedArea: boolean }>();
  for (const chart of liveVisitCharts(charts)) {
    const hasChartedArea = hasChartedContent(chart, blocks);
    const chosen = out.get(chart.appointment_id);
    if (!chosen || (hasChartedArea && !chosen.hasChartedArea)) out.set(chart.appointment_id, { sessionId: chart.id, hasChartedArea });
  }
  return out;
}
