import type { SupabaseClient } from "@supabase/supabase-js";
import type { Slot } from "@/lib/booking/slots";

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

export type DaySlots = { date: string; slots: Slot[] };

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
  const { data, error } = await admin.rpc("public_no_preference_slot_candidates", {
    p_studio_id: studioId,
    p_service_id: serviceId,
    p_local_dates: open.map((d) => d.date),
    p_duration_minutes: serviceDurationMinutes,
  });
  if (error || !Array.isArray(data)) {
    throw new Error("availability_read_failed: public_no_preference_slot_candidates");
  }
  const allowed = new Map<string, Set<number>>();
  for (const row of data as Array<{ local_date: string; starts_at: string }>) {
    const starts = allowed.get(row.local_date) ?? new Set<number>();
    starts.add(Date.parse(row.starts_at));
    allowed.set(row.local_date, starts);
  }
  return open
    .map((d) => ({ date: d.date, slots: d.slots.filter((s) => allowed.get(d.date)?.has(Date.parse(s.start)) === true) }))
    .filter((d) => d.slots.length > 0);
}
