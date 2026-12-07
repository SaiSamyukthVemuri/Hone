import type { SupabaseClient } from "@supabase/supabase-js";

export function practitionerHoursOn(studio: {
  practitioner_capacity_enabled?: boolean | null;
  practitioner_hours_enabled?: boolean | null;
}): boolean {
  return studio.practitioner_capacity_enabled === true || studio.practitioner_hours_enabled === true;
}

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
