import "server-only";
import { parseAdminUserIds } from "@/lib/admin";
import { founderMetrics, type StudioWeek } from "./metrics";

type Completion = { studio_id: string; chart_completed_at: string };
type Snapshot = { data: Completion[] | null; count: number | null; error: unknown };

function cohort(raw: string): Map<string, StudioWeek> {
  const config: unknown = JSON.parse(raw);
  const studios = new Map<string, StudioWeek>();
  if (!Array.isArray(config) || !config.length || config.length > 25) throw new Error("Invalid cohort");
  for (const item of config) {
    const { id, plan, currency, monthlyCents } = item;
    if (typeof id !== "string" || parseAdminUserIds(id)[0] !== id || studios.has(id)) {
      throw new Error("Invalid studio");
    }
    let subscription: StudioWeek["subscription"];
    if (plan === "paid" && Object.keys(item).length === 4 &&
        (currency === "CAD" || currency === "USD") && Number.isSafeInteger(monthlyCents) && monthlyCents > 0) {
      subscription = { state: "paid", currency, monthlyCents };
    } else if ((plan === "free" || plan === "inactive") && Object.keys(item).length === 2) {
      subscription = { state: plan };
    } else {
      throw new Error("Invalid subscription");
    }
    studios.set(id, {
      studioKey: id, cohort: "independent", previousCharts: 0, charts: 0, timedSeconds: [], subscription,
    });
  }
  return studios;
}

export async function weeklySnapshot(
  raw: string,
  now: number,
  read: (ids: string[], start: string, end: string) => Promise<Snapshot>,
) {
  const studios = cohort(raw);
  const week = 7 * 86400000;
  const end = Math.floor(now / 86400000) * 86400000;
  const start = end - 2 * week;
  const result = await read([...studios.keys()], new Date(start).toISOString(), new Date(end).toISOString());
  if (result.error || !result.data || result.count !== result.data.length) throw new Error("Incomplete snapshot");
  for (const row of result.data) {
    const studio = studios.get(row.studio_id);
    const at = Date.parse(row.chart_completed_at);
    if (!studio || !(at >= start && at < end)) throw new Error("Unexpected chart");
    if (at < end - week) studio.previousCharts++;
    else studio.charts++;
  }
  return {
    from: new Date(end - week).toISOString().slice(0, 10),
    through: new Date(end - 86400000).toISOString().slice(0, 10),
    totals: founderMetrics([...studios.values()]),
  };
}
