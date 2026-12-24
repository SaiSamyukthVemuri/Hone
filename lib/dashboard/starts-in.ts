import { formatInsightHours } from "@/lib/calendar/time-insights";

export function startsInText(startsAt: string, nowMs: number): string {
  const minutes = Math.ceil((Date.parse(startsAt) - nowMs) / 60_000);
  return minutes <= 0 ? "Started" : `In ${formatInsightHours(minutes)}`;
}
