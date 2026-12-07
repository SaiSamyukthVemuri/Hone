import type { SupabaseClient } from "@supabase/supabase-js";
import type { Slot } from "@/lib/booking/slots";
import { EXPORT_PAGE_SIZE, fetchAllRows } from "@/lib/export/paginate";

export type DaySlots = { date: string; slots: Slot[] };

export const NO_PREFERENCE_DATES_PER_READ = 31;

type CandidateRow = { local_date: string; starts_at: string };

export async function narrowToNoPreference(
  admin: SupabaseClient,
  studioId: string,
  serviceId: string,
  serviceDurationMinutes: number,
  days: readonly DaySlots[],
): Promise<DaySlots[]> {
  const open = days.filter((d) => d.slots.length > 0);
  if (open.length === 0) return [];
  const rows: CandidateRow[] = [];
  for (let i = 0; i < open.length; i += NO_PREFERENCE_DATES_PER_READ) {
    const dates = open.slice(i, i + NO_PREFERENCE_DATES_PER_READ).map((d) => d.date);
    const read = await fetchAllRows<CandidateRow>(
      (from, to) =>
        admin
          .rpc("public_no_preference_slot_candidates", {
            p_studio_id: studioId,
            p_service_id: serviceId,
            p_local_dates: dates,
            p_duration_minutes: serviceDurationMinutes,
          })
          .order("local_date", { ascending: true })
          .order("starts_at", { ascending: true })
          .range(from, to)
          .then((r) => (r.error || Array.isArray(r.data) ? r : { data: null, error: { message: "no rows array" } })),
      { pageSize: EXPORT_PAGE_SIZE, rowKey: (r) => `${r.local_date}|${r.starts_at}` },
    );
    if (read.error || !Array.isArray(read.data)) {
      throw new Error("availability_read_failed: public_no_preference_slot_candidates");
    }
    rows.push(...read.data);
  }
  const allowed = new Map<string, Set<number>>();
  for (const row of rows) {
    const starts = allowed.get(row.local_date) ?? new Set<number>();
    starts.add(Date.parse(row.starts_at));
    allowed.set(row.local_date, starts);
  }
  return open
    .map((d) => ({ date: d.date, slots: d.slots.filter((s) => allowed.get(d.date)?.has(Date.parse(s.start)) === true) }))
    .filter((d) => d.slots.length > 0);
}
