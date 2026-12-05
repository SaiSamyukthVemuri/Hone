import type { SupabaseClient } from "@supabase/supabase-js";

// The open weekly days that make a studio publicly bookable are its STUDIO-WIDE
// ones (practitioner_id is null).
//
// Codex P2 on #1977. Both public booking commands refuse a studio with no open
// studio-wide weekly day: create_public_appointment (0170) and
// create_public_appointment_v2 (0416) answer `public_booking_unavailable` before
// they look at any practitioner. A practitioner's own weekly hours (capacity, or
// individual hours on, 0417) do not count there. A readiness read that counted
// them offered times that every submit then refused. Every public readiness read
// (the booking page, the day list, "Next available", the range loader and
// submit) goes through this one query, so they all refuse together, with the
// existing unavailable state. The portal already reads the same way
// (lib/portal/queries.ts).
export function readOpenStudioWideWeeklyDays(admin: SupabaseClient, studioId: string) {
  return admin
    .from("studio_availability_default")
    .select("is_open,open_time,close_time")
    .eq("studio_id", studioId)
    .is("practitioner_id", null)
    .eq("is_open", true);
}

type WeeklyDay = { is_open: boolean | null; open_time: string | null; close_time: string | null };

/** Open days that have both times: the `openAvailabilityDaysCount` isPubliclyBookable takes. */
export function countOpenWeeklyDays(rows: readonly WeeklyDay[] | null | undefined): number {
  return (rows ?? []).filter(
    (d) => d.is_open === true && typeof d.open_time === "string" && typeof d.close_time === "string",
  ).length;
}
