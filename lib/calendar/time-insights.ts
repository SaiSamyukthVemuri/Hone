import { isSelected, type PractitionerSelection } from "@/lib/calendar/practitioner-selection";

export const EXCLUDED_STATUSES: ReadonlySet<string> = new Set(["cancelled", "voided"]);

export type InsightAppointment = {
  id?: string;
  status: string;
  starts_at: string;
  ends_at: string;
  practitioner_id: string | null;
};

export type InsightPeriod = { startMs: number; endMs: number };

export function insightPeriod(start: Date, end: Date): InsightPeriod {
  return { startMs: start.getTime(), endMs: end.getTime() };
}

export type TimeInsightsTotals = { minutes: number; count: number };

export function computeTimeInsights(args: {
  appointments: ReadonlyArray<InsightAppointment>;
  period: InsightPeriod;
  selection: PractitionerSelection;
}): TimeInsightsTotals {
  const { period, selection } = args;
  if (!(period.endMs > period.startMs)) return { minutes: 0, count: 0 };
  let ms = 0;
  let count = 0;
  const seen = new Set<string>();
  for (const a of args.appointments) {
    if (EXCLUDED_STATUSES.has(a.status)) continue;
    if (!isSelected(selection, a.practitioner_id)) continue;
    if (a.id !== undefined) {
      if (seen.has(a.id)) continue;
      seen.add(a.id);
    }
    const start = Date.parse(a.starts_at);
    const end = Date.parse(a.ends_at);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
    const inside = Math.min(end, period.endMs) - Math.max(start, period.startMs);
    if (inside > 0) {
      ms += inside;
      count += 1;
    } else if (end === start && start >= period.startMs && start < period.endMs) {
      count += 1;
    }
  }
  return { minutes: Math.round(ms / 60_000), count };
}

export function formatInsightHours(minutes: number): string {
  const total = Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes) : 0;
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0 && m === 0) return "0 h";
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} h`;
  return `${h} h ${m} min`;
}

export function formatInsightSummary(t: TimeInsightsTotals): string {
  return `${formatInsightHours(t.minutes)} · ${t.count} ${t.count === 1 ? "appointment" : "appointments"}`;
}

export const INSIGHTS_RULE =
  "Booked appointment time. Cancelled and voided appointments are not counted; scheduled, completed and no-show are. Blocks, breaks and closures are never counted. An appointment crossing the period's edge counts only its minutes inside the period.";

export function selectionPhrase(args: {
  mode: PractitionerSelection["mode"];
  selectedNames: ReadonlyArray<string>;
  listedCount: number;
}): string {
  const { mode, selectedNames, listedCount } = args;
  if (mode === "none" || selectedNames.length === 0) return "no practitioner selected";
  if (mode === "all" && listedCount > 1) return "all selected";
  if (selectedNames.length === 1) return `${selectedNames[0]} selected`;
  return `${selectedNames.length} practitioners selected`;
}

export type TimeInsightsModel = TimeInsightsTotals & {
  label: string;
  hoursText: string;
  summary: string;
};

export function buildTimeInsights(args: {
  appointments: ReadonlyArray<InsightAppointment>;
  period: InsightPeriod;
  selection: PractitionerSelection;
  periodLabel: string;
  practitioners: ReadonlyArray<{ id: string; name: string }>;
}): TimeInsightsModel {
  const totals = computeTimeInsights(args);
  const selectedNames = args.practitioners.filter((p) => isSelected(args.selection, p.id)).map((p) => p.name);
  const phrase = selectionPhrase({ mode: args.selection.mode, selectedNames, listedCount: args.practitioners.length });
  return {
    ...totals,
    label: `${args.periodLabel} · ${phrase}`,
    hoursText: formatInsightHours(totals.minutes),
    summary: formatInsightSummary(totals),
  };
}
