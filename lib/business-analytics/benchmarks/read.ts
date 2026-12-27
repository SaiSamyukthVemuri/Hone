import type { SupabaseClient } from "@supabase/supabase-js";
import { lastClosedMonth, networkRates, outcomes, studioTotals, type BenchmarkReport } from "./report";

export async function readBenchmarks(
  db: SupabaseClient,
  studio: { id: string; timezone: string },
  now: Date,
  snapshot: string | undefined,
): Promise<BenchmarkReport> {
  const period = lastClosedMonth(now, studio.timezone);
  const [completed, cancelled, noShow] = await Promise.all(outcomes.map(async status => {
    const { count, error } = await db.from("appointments")
      .select("id", { count: "exact", head: true })
      .eq("studio_id", studio.id)
      .gte("starts_at", period.from)
      .lt("starts_at", period.until)
      .eq("status", status);
    return error ? null : count;
  }));
  return {
    label: period.label,
    studio: studioTotals(completed, cancelled, noShow),
    network: networkRates(snapshot, period.month),
  };
}
