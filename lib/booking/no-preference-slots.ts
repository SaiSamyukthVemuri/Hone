import type { SupabaseClient } from "@supabase/supabase-js";
import type { Slot } from "@/lib/booking/slots";
import { EXPORT_PAGE_SIZE, fetchAllRows } from "@/lib/export/paginate";

// HON-146 (0421). What "No preference" may offer.
//
// A booking with no practitioner chosen goes through `create_public_appointment`
// (the public page's No preference for existing and new clients, waitlist
// invitations, and portal rebook). Its availability check,
// `validate_public_booking_slot`, now also requires on a capacity-off studio
// that at least one ELIGIBLE practitioner can take the whole service then (the
// any-available resolver's rule, 0222). A time no eligible practitioner can take
// is refused, so it must not be offered either.
//
// The studio's slots still come from the slot engine (`buildDaySlots`, labels
// included); this narrows them to the times
// `public_no_preference_slot_candidates` returns for the same dates, in ONE
// database call. On a capacity-on studio the database returns the studio's own
// candidates, so nothing changes there.
//
// A failed read throws `availability_read_failed:`, as the other public readers
// do: a read that failed is not an empty day.
//
// EVERY CANDIDATE, HOWEVER LONG THE WINDOW (Codex P2 on #1994). PostgREST caps
// a response at `max_rows` (1000 in supabase/config.toml) and sets NO error
// when it does. A 365-day invitation window has more candidates than that, so
// one unbounded read dropped every time after roughly day 125 and those days
// showed no times. So the dates are read a window at a time
// (NO_PREFERENCE_DATES_PER_READ), which also keeps each call's own work small,
// and each window is paged with `fetchAllRows` on the function's total order
// (local_date, starts_at: one row per date and time). The boundary key makes a
// window that changes between pages be read again, never spliced.

export type DaySlots = { date: string; slots: Slot[] };

/** Dates per database call: a month, so a year-long window is about a dozen calls. */
export const NO_PREFERENCE_DATES_PER_READ = 31;

type CandidateRow = { local_date: string; starts_at: string };

/** The days' slots that No preference may offer. Only days with a slot left are returned. */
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
          // A page with no rows array is a failed read, not the end of the window.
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
