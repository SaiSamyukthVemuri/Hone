import { createClient } from "@/lib/supabase/server";
import {
  CHARTED_WINDOW_DAYS,
  readFirstChartedByAppointment,
  summarizeChartedWithin24h,
  type ChartedWithin24hMetrics,
} from "./practice-metrics";

export async function getPersonalChartedWithin24h(
  studioId: string,
  practitionerId: string,
  nowIso: string,
): Promise<ChartedWithin24hMetrics> {
  const supabase = await createClient();
  const windowStartIso = new Date(
    new Date(nowIso).getTime() - CHARTED_WINDOW_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();

  const { data: appts, error } = await supabase
    .from("appointments")
    .select("id, ends_at")
    .eq("studio_id", studioId)
    .eq("practitioner_id", practitionerId)
    .eq("status", "completed")
    .gte("ends_at", windowStartIso)
    .lte("ends_at", nowIso);
  if (error) throw new Error("Failed to load personal charting");
  const completed = (appts ?? []) as Array<{ id: string; ends_at: string }>;

  const firstCharted = await readFirstChartedByAppointment(supabase, studioId, completed.map((a) => a.id));
  if (!firstCharted) throw new Error("Failed to load personal charting");

  return summarizeChartedWithin24h(
    completed.map((a) => ({ endsAt: a.ends_at, firstChartedAt: firstCharted.get(a.id) ?? null })),
  );
}
