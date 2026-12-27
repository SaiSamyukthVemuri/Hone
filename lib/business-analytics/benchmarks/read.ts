import type { SupabaseClient } from "@supabase/supabase-js";
import { lastClosedMonth, networkRates, studioTotals } from "./report";

export async function readBenchmarks(
  db: SupabaseClient,
  studio: { id: string; timezone: string },
  now: Date,
) {
  const period = lastClosedMonth(now, studio.timezone);
  const unavailable = { label: period.label, studio: null, network: null, participation: null };
  const { data, error } = await db.rpc("read_studio_benchmarks", { p_studio: studio.id });
  if (error || !data || data.month !== period.month ||
      typeof data.enabled !== "boolean" || typeof data.joined !== "boolean" ||
      !Number.isSafeInteger(data.revision) || data.revision < 0) return unavailable;

  const enabled: boolean = data.enabled;
  const joined: boolean = data.joined;
  const revision: number = data.revision;
  return {
    label: period.label,
    studio: studioTotals(data.completed, data.cancelled, data.no_show),
    network: enabled && joined ? networkRates(JSON.stringify(data.network), period.month) : null,
    participation: { enabled, joined, revision },
  };
}
