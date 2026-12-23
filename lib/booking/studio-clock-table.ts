import "server-only";
import type { StudioClock } from "./studio-clock";
import { tzOffsetMinutes } from "./tz";

const YEARS_BACK = 10;
const YEARS_AHEAD = 5;
const MINUTE = 60_000;
const WEEK = 7 * 24 * 60 * MINUTE;

const BUILT = new Map<string, StudioClock | null>();

export function studioClockTable(timeZone: string, now: Date = new Date()): StudioClock | null {
  const year = now.getUTCFullYear();
  const key = `${year} ${timeZone}`;
  let clock = BUILT.get(key);
  if (clock === undefined) {
    clock = build(timeZone, Date.UTC(year - YEARS_BACK, 0, 1), Date.UTC(year + YEARS_AHEAD, 0, 1));
    BUILT.set(key, clock);
  }
  return clock;
}

function build(timeZone: string, from: number, until: number): StudioClock | null {
  const offsetAt = (ms: number) => tzOffsetMinutes(new Date(ms), timeZone);
  try {
    const offsets: StudioClock["offsets"] = [[from, offsetAt(from)]];
    for (let start = from; start < until; start += WEEK) {
      const minutes = offsetAt(start + WEEK);
      if (minutes === offsets.at(-1)![1]) continue;
      let before = start;
      let after = start + WEEK;
      while (after - before > MINUTE) {
        const middle = before + Math.floor((after - before) / 2 / MINUTE) * MINUTE;
        if (offsetAt(middle) === minutes) after = middle;
        else before = middle;
      }
      offsets.push([after, minutes]);
    }
    return { timeZone, until, offsets };
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}
