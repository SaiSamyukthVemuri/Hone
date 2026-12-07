import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchPublicSlotsForDates } from "@/lib/booking/public-slot-range";
import { addDays, localDateString } from "@/lib/booking/tz";
import { consultationsThatFit } from "@/lib/waitlist/consultation-capacity";

export type FitInput = {
  admin: Pick<SupabaseClient, "from">;
  studioId: string;
  serviceId: string;
  windowDays: number;
  allowedWeekdays: readonly number[] | null;
};

export type FitResult = { ok: true; fit: number; firstDate: string } | { ok: false };

export async function computeConsultationFit(input: FitInput): Promise<FitResult> {
  try {
    const { data: row, error } = await input.admin
      .from("studios")
      .select("slug, timezone, buffer_minutes")
      .eq("id", input.studioId)
      .maybeSingle();
    if (error || !row) return { ok: false };

    const weekdays = input.allowedWeekdays;
    const first = localDateString(new Date(), row.timezone as string);
    const dates: string[] = [];
    for (let i = 0; i < input.windowDays; i += 1) {
      const d = addDays(first, i);
      const dow = new Date(`${d}T12:00:00Z`).getUTCDay();
      if (weekdays === null || weekdays.length === 0 || weekdays.includes(dow)) dates.push(d);
    }
    if (dates.length === 0) return { ok: true, fit: 0, firstDate: first };

    const range = await fetchPublicSlotsForDates({
      slug: row.slug as string,
      serviceId: input.serviceId,
      dates,
    });
    if (!range.ok) return range.reason === "no_open_days" ? { ok: true, fit: 0, firstDate: first } : { ok: false };
    return { ok: true, fit: consultationsThatFit(range.slots, Number(row.buffer_minutes ?? 0)), firstDate: first };
  } catch {
    return { ok: false };
  }
}
