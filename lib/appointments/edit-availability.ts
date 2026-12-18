import type { SupabaseClient } from "@supabase/supabase-js";
import { pickDayWindow } from "@/lib/booking/slots";
import { getStudioWideDaySafe, getStudioWideOverrideDaySafe } from "@/lib/booking/studio-wide-availability";
import { localDateString, localDayOfWeek, utcInstantFromLocal } from "@/lib/booking/tz";

export async function studioDayBlockedOut(admin: SupabaseClient, studioId: string, localDate: string): Promise<boolean> {
  const { data, error } = await admin
    .from("studio_blockouts")
    .select("starts_on")
    .eq("studio_id", studioId)
    .lte("starts_on", localDate)
    .gte("ends_on", localDate)
    .limit(1);
  if (error) throw new Error("availability_read_failed:blockouts");
  return ((data ?? []) as unknown[]).length > 0;
}

export type StudioWideEditVerdict = "ok" | "studio_blocked" | "studio_closed" | "studio_outside_hours";

// validate_appointment_availability checks working hours and full-day blockouts only in capacity mode, so a studio with
// capacity off gets the same rules here against its studio-wide hours. A blockout is never overridable, as in the RPC.
export async function studioWideEditVerdict(
  admin: SupabaseClient,
  p: { studioId: string; timezone: string; start: Date; end: Date; allowOutsideAvailability: boolean },
): Promise<StudioWideEditVerdict> {
  const localDate = localDateString(p.start, p.timezone);
  if (await studioDayBlockedOut(admin, p.studioId, localDate)) return "studio_blocked";
  if (p.allowOutsideAvailability) return "ok";

  const override = await getStudioWideOverrideDaySafe(admin, p.studioId, localDate);
  const day = override ? null : await getStudioWideDaySafe(admin, p.studioId, localDayOfWeek(p.start, p.timezone));
  const { isOpen, openTime, closeTime } = pickDayWindow(override, day);
  if (!isOpen || !openTime || !closeTime) return "studio_closed";
  if (localDateString(p.end, p.timezone) !== localDate) return "studio_outside_hours";
  const openMs = utcInstantFromLocal(localDate, openTime, p.timezone).getTime();
  const closeMs = utcInstantFromLocal(localDate, closeTime, p.timezone).getTime();
  if (p.start.getTime() < openMs || p.end.getTime() > closeMs) return "studio_outside_hours";
  return "ok";
}
