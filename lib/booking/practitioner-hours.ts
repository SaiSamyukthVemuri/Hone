import type { SupabaseClient } from "@supabase/supabase-js";

// HON-48 slice 1b (migration 0417): whether a practitioner's OWN working hours
// (weekly hours and date overrides) apply in this studio. They apply in
// capacity mode, or when the owner has turned on the separate
// practitioner-hours switch. Mirrors public.studio_practitioner_hours_on.
//
// This decides only the WINDOW. Capacity alone still decides resource keys
// (parallel bookings), scoped blocks and breaks, and service eligibility.
export function practitionerHoursOn(studio: {
  practitioner_capacity_enabled?: boolean | null;
  practitioner_hours_enabled?: boolean | null;
}): boolean {
  return studio.practitioner_capacity_enabled === true || studio.practitioner_hours_enabled === true;
}

// HON-48 (5 Dec): whether any personal hours are saved while they are not in
// use, so the page can say they are kept and come back when individual hours
// are turned on. `practitionerId` null asks about the whole studio. Today's and
// later date changes count; past ones do not. A read failure answers false:
// this only decides whether a reassuring line is shown.
export async function savedPersonalHoursExist(
  supabase: SupabaseClient,
  studioId: string,
  practitionerId: string | null,
  today: string,
): Promise<boolean> {
  const scoped = (table: string) => {
    const q = supabase.from(table).select("id", { count: "exact", head: true }).eq("studio_id", studioId);
    return practitionerId ? q.eq("practitioner_id", practitionerId) : q.not("practitioner_id", "is", null);
  };
  try {
    const [weekly, dated] = await Promise.all([
      scoped("studio_availability_default"),
      scoped("studio_availability_overrides").gte("effective_date", today),
    ]);
    if (weekly.error || dated.error) return false;
    return (weekly.count ?? 0) + (dated.count ?? 0) > 0;
  } catch {
    return false;
  }
}
