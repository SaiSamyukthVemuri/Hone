import "server-only";

import { localDateString } from "@/lib/booking/tz";
import { daysBetween, rangeLabel } from "@/lib/business-analytics/period";
import { formatAreaLabel, resolveBlockAreas } from "@/lib/sessions/block-areas";
import { isChartedSessionCandidate } from "@/lib/sessions/charted-session";
import type { IntelligenceBlockInput } from "@/lib/sessions/treatment-intelligence";
import type { Session } from "@/lib/types/database";

type Visit = Pick<Session,
  "id" | "studio_id" | "client_id" | "modality" | "record_status" | "deleted_at" |
  "started_at" | "chart_completed_at" | "chart_completion_tracked"
>;

type Block = Pick<IntelligenceBlockInput,
  "session_id" | "primary_area" | "side" | "structured_areas" | "minutes_performed"
> & {
  id: string;
  electrolysis_entries: readonly { hairs_treated: number | null; deleted_at: string | null }[] | null;
};

type Day = { date: string; minutes: number | null; hairs: number | null };
type Series = { name: string; label: string; days: Map<string, Day> };

function tenth(value: number) {
  return Math.round(value * 10) / 10;
}

function add(total: number | null, amount: number | null) {
  return total !== null && amount !== null && amount > 0 && Number.isFinite(amount) ? total + amount : null;
}

function summarize(days: Day[]) {
  const startLocal = days[0].date;
  const lastLocal = days[days.length - 1].date;
  const minutes = days.reduce<number | null>((n, d) => add(n, d.minutes), 0);
  const hairs = days.reduce<number | null>((n, d) => add(n, d.hairs), 0);
  return {
    dates: rangeLabel({ startLocal, lastLocal }),
    minutes: minutes === null ? null : tenth(minutes / days.length),
    hairs: hairs === null ? null : tenth(hairs / days.length),
    rate: hairs === null || minutes === null ? null : tenth(hairs / minutes),
    gap: tenth(daysBetween(startLocal, lastLocal) / (days.length - 1)),
  };
}

export type AreaTrend = {
  label: string;
  previous: ReturnType<typeof summarize>;
  latest: ReturnType<typeof summarize>;
};

export function areaTrends(input: {
  studioId: string;
  clientId: string;
  timeZone: string;
  nowMs: number;
  sessions: readonly Visit[];
  blocks: readonly Block[];
}): Map<string, AreaTrend[]> | null {
  const sessions = new Map<string, Visit>();
  for (const s of input.sessions) {
    if (s.studio_id !== input.studioId || s.client_id !== input.clientId || sessions.has(s.id)) return null;
    sessions.set(s.id, s);
  }

  const seen = new Set<string>();
  const series = new Map<string, Series>();
  const dates = new Map<string, string>();
  for (const b of input.blocks) {
    const s = sessions.get(b.session_id);
    if (!s || seen.has(b.id)) return null;
    seen.add(b.id);
    if (!isChartedSessionCandidate(s) || (s.chart_completion_tracked && !s.chart_completed_at)) continue;
    const at = Date.parse(s.started_at);
    if (!Number.isFinite(at)) return null;
    if (at > input.nowMs) continue;
    const date = dates.get(s.id) ?? localDateString(new Date(at), input.timeZone);
    dates.set(s.id, date);
    const areas = resolveBlockAreas(b.structured_areas, b);
    for (const area of areas) {
      const name = area.area.trim().toLowerCase();
      if (!name) continue;
      const key = [s.modality, area.laterality, name].join("/");
      let group = series.get(key);
      if (!group) {
        group = { name, label: formatAreaLabel(area) + " · " + (s.modality === "laser" ? "Laser" : "Electrolysis"), days: new Map() };
        series.set(key, group);
      }
      const day = group.days.get(date) ?? { date, minutes: 0, hairs: 0 };
      const entries = b.electrolysis_entries?.filter((e) => !e.deleted_at);
      day.minutes = add(day.minutes, areas.length === 1 ? b.minutes_performed : null);
      day.hairs = areas.length === 1 && s.modality === "electrolysis" && entries?.length
        ? entries.reduce<number | null>((n, e) => add(n, e.hairs_treated), day.hairs)
        : null;
      group.days.set(date, day);
    }
  }

  const trends = new Map<string, AreaTrend[]>();
  for (const { name, label, days } of series.values()) {
    if (days.size < 6) continue;
    const ordered = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
    const list = trends.get(name) ?? [];
    list.push({ label, previous: summarize(ordered.slice(-6, -3)), latest: summarize(ordered.slice(-3)) });
    trends.set(name, list);
  }
  for (const list of trends.values()) list.sort((a, b) => a.label.localeCompare(b.label));
  return trends;
}
