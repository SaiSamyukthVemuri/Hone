import type { Session } from "@/lib/types/database";

export const ASKED_MODALITY_PARAM = "asked";

const CHART_NAME = { electrolysis: "an electrolysis chart", laser: "a laser chart" } as const;
type ChartModality = keyof typeof CHART_NAME;

const isModality = (value: unknown): value is ChartModality => value === "electrolysis" || value === "laser";

export function existingChartHref(clientId: string, chartId: string, asked: ChartModality): string {
  return `/clients/${encodeURIComponent(clientId)}/sessions/${encodeURIComponent(chartId)}?${ASKED_MODALITY_PARAM}=${asked}`;
}

// Constraint: the link only says what was asked; every fact shown comes from the chart itself.
export function visitAlreadyCharted(
  asked: unknown,
  chart: Pick<Session, "modality" | "practitioner_id" | "appointment_id">,
  viewerId: string,
  startedBy: string | null,
): string | null {
  if (!isModality(asked) || !isModality(chart.modality) || !chart.appointment_id) return null;
  const mine = chart.practitioner_id === viewerId;
  if (mine && asked === chart.modality) return null;
  const who = mine ? " that you started" : `, started by ${startedBy ?? "another practitioner"}`;
  const other = asked === chart.modality ? "second chart" : `${asked} chart`;
  return `This appointment already has ${CHART_NAME[chart.modality]}${who}. That chart is open below. No ${other} was started.`;
}
