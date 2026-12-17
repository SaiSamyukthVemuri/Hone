import { localDateString, localTimeString, tzOffsetMinutes } from "@/lib/booking/tz";

const BISECT_WINDOW_MS = 36 * 60 * 60 * 1000;

const TRANSITION_SCAN_SLICES = 12;

function localDateOf(t: number, tz: string): string {
  return localDateString(new Date(t), tz);
}

function offsetAt(t: number, tz: string): number {
  return tzOffsetMinutes(new Date(Math.floor(t / 1000) * 1000), tz);
}

function bisectTransition(lo: number, hi: number, tz: string): number {
  const startOffset = offsetAt(lo, tz);
  while (hi - lo > 1000) {
    const mid = Math.floor((lo + Math.floor((hi - lo) / 2)) / 1000) * 1000;
    if (mid <= lo || mid >= hi) break;
    if (offsetAt(mid, tz) === startOffset) lo = mid;
    else hi = mid;
  }
  return hi;
}

function transitionsIn(lo: number, hi: number, tz: string): number[] {
  const out: number[] = [];
  const step = Math.ceil((hi - lo) / TRANSITION_SCAN_SLICES);
  for (let a = lo; a < hi; a += step) {
    const b = Math.min(a + step, hi);
    if (offsetAt(a, tz) !== offsetAt(b, tz)) {
      out.push(bisectTransition(a, b, tz));
    }
  }
  return out;
}

function segmentStartOfDate(
  start: number,
  end: number,
  wallUtcMs: number,
  ymd: string,
  tz: string,
): number | null {
  const offsetMin = offsetAt(start, tz);
  const midnight = Math.round(wallUtcMs - offsetMin * 60_000);
  if (midnight >= start && midnight < end && localDateOf(midnight, tz) === ymd) {
    return midnight;
  }
  if (localDateOf(start, tz) === ymd) return start;
  return null;
}

function assertFirstInstant(t: number, ymd: string, tz: string): boolean {
  return localDateOf(t, tz) === ymd && localDateOf(t - 1, tz) !== ymd;
}

export function studioLocalDateInstant(ymd: string, timezone: string | null): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  if (typeof timezone !== "string" || timezone.length === 0) return null;

  const wallUtc = Date.parse(`${ymd}T00:00:00.000Z`);
  if (!Number.isFinite(wallUtc)) return null;

  try {
    const lo = wallUtc - BISECT_WINDOW_MS;
    const hi = wallUtc + BISECT_WINDOW_MS;
    const bounds = [lo, ...transitionsIn(lo, hi, timezone), hi];

    for (let i = 0; i < bounds.length - 1; i += 1) {
      const found = segmentStartOfDate(bounds[i], bounds[i + 1], wallUtc, ymd, timezone);
      if (found !== null) {
        return assertFirstInstant(found, ymd, timezone)
          ? new Date(found).toISOString()
          : null;
      }
    }
    return null;
  } catch {
    return null;
  }
}
