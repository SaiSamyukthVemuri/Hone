import type { SupabaseClient } from "@supabase/supabase-js";

export function readOpenStudioWideWeeklyDays(admin: SupabaseClient, studioId: string) {
  return admin
    .from("studio_availability_default")
    .select("is_open,open_time,close_time")
    .eq("studio_id", studioId)
    .is("practitioner_id", null)
    .eq("is_open", true);
}

type WeeklyDay = { is_open: boolean | null; open_time: string | null; close_time: string | null };

export function countOpenWeeklyDays(rows: readonly WeeklyDay[] | null | undefined): number {
  return (rows ?? []).filter(
    (d) => d.is_open === true && typeof d.open_time === "string" && typeof d.close_time === "string",
  ).length;
}
