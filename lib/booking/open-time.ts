import { protectedIntervals, type DaySlotInput } from "./slots";
import { utcInstantFromLocal } from "./tz";

export type OpenStretch = { startMs: number; endMs: number };

type OpenDay = Pick<DaySlotInput, "dateStr" | "tz" | "duration" | "buffer" | "openTime" | "closeTime" | "reservations">;

// Constraint: a stretch is time where buildDaySlots can still place a whole visit of this length; the two must agree.
export function openStretches(day: OpenDay, now: Date): OpenStretch[] {
  const neededMs = day.duration * 60_000;
  const bufferMs = Math.max(0, day.buffer) * 60_000;
  const closeMs = utcInstantFromLocal(day.dateStr, day.closeTime, day.tz).getTime();
  const stretches: OpenStretch[] = [];
  let from = Math.max(utcInstantFromLocal(day.dateStr, day.openTime, day.tz).getTime(), now.getTime() + 1);
  const until = (end: number) => {
    if (end - from >= neededMs) stretches.push({ startMs: from, endMs: end });
  };
  for (const busy of protectedIntervals(day.reservations, day.buffer).sort((a, b) => a.start - b.start)) {
    if (busy.end <= from) continue;
    until(Math.min(closeMs, busy.start - bufferMs));
    from = Math.max(from, busy.end);
  }
  until(closeMs);
  return stretches;
}
