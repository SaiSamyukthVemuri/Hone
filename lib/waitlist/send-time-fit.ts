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

type ConsultationWindow = { slug: string; firstDate: string; buffer: number };

export async function loadConsultationWindow(input: Pick<FitInput, "admin" | "studioId">): Promise<ConsultationWindow | null> {
  const { data: row, error } = await input.admin
    .from("studios")
    .select("slug, timezone, buffer_minutes")
    .eq("id", input.studioId)
    .maybeSingle();
  if (error || !row) return null;
  return {
    slug: row.slug as string,
    firstDate: localDateString(new Date(), row.timezone as string),
    buffer: Number(row.buffer_minutes ?? 0),
  };
}

export async function computeConsultationFit(input: FitInput): Promise<FitResult> {
  try {
    const window = await loadConsultationWindow(input);
    if (!window) return { ok: false };
    return await computeConsultationFitForWindow(input, window);
  } catch {
    return { ok: false };
  }
}

export async function computeConsultationFitForWindow(
  input: Pick<FitInput, "allowedWeekdays" | "windowDays" | "serviceId">,
  window: ConsultationWindow,
): Promise<FitResult> {
  const weekdays = input.allowedWeekdays;
  const first = window.firstDate;
  const dates: string[] = [];
  for (let i = 0; i < input.windowDays; i += 1) {
    const d = addDays(first, i);
    const dow = new Date(`${d}T12:00:00Z`).getUTCDay();
    if (weekdays === null || weekdays.length === 0 || weekdays.includes(dow)) dates.push(d);
  }
  if (dates.length === 0) return { ok: true, fit: 0, firstDate: first };

  const range = await fetchPublicSlotsForDates({
    slug: window.slug,
    serviceId: input.serviceId,
    dates,
  });
  if (!range.ok) return range.reason === "no_open_days" ? { ok: true, fit: 0, firstDate: first } : { ok: false };
  return { ok: true, fit: consultationsThatFit(range.slots, window.buffer), firstDate: first };
}
