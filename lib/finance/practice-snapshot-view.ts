import { resolvePeriodRange, type ReportingPeriod } from "@/lib/booking/reporting-period";
import { addDays } from "@/lib/booking/tz";

export const MAX_PERIODS_BACK = 60;

export type SnapshotRange = { key: ReportingPeriod; label: string; dates: string; startLocal: string; endLocalExclusive: string };

// Constraint: a null amount was not read or has no price. Its note says which, and it is never a zero.
export type SnapshotAmount = { amount: string | null; notes: string[] };
export type SnapshotPeriodView = { key: ReportingPeriod; label: string; dates: string; booked: SnapshotAmount; collected: SnapshotAmount };
export type SnapshotView = { back: number; olderAllowed: boolean; currency: string | null; periods: SnapshotPeriodView[] };

export function readPeriodsBack(value: string | null): number | null {
  if (value === null) return 0;
  if (!/^\d{1,3}$/.test(value)) return null;
  const back = Number(value);
  return back <= MAX_PERIODS_BACK ? back : null;
}

const day = (date: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(new Date(date + "T12:00:00Z"));

function monthStart(todayLocal: string, back: number): string {
  const [year, month] = todayLocal.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1 - back, 1, 12)).toISOString().slice(0, 10);
}

const NAMES: Record<ReportingPeriod, readonly [string, string, string]> = {
  today: ["Today", "Yesterday", "days ago"],
  week: ["This week", "Last week", "weeks ago"],
  month: ["This month", "Last month", "months ago"],
};

export function snapshotRanges(todayLocal: string, back: number): SnapshotRange[] {
  const anchor: Record<ReportingPeriod, string> = { today: addDays(todayLocal, -back), week: addDays(todayLocal, -7 * back), month: monthStart(todayLocal, back) };
  return (["today", "week", "month"] as const).map((key) => {
    const { startLocal, endLocalExclusive } = resolvePeriodRange(anchor[key], key);
    const last = addDays(endLocalExclusive, -1);
    const dates = {
      today: () => day(startLocal, { weekday: "short", month: "short", day: "numeric", year: "numeric" }),
      week: () => `${day(startLocal, { month: "short", day: "numeric" })} to ${day(last, { month: "short", day: "numeric", year: "numeric" })}`,
      month: () => day(startLocal, { month: "long", year: "numeric" }),
    }[key]();
    return { key, label: back < 2 ? NAMES[key][back]! : `${back} ${NAMES[key][2]}`, dates, startLocal, endLocalExclusive };
  });
}

type LocalRange = Pick<SnapshotRange, "startLocal" | "endLocalExclusive">;

export function rangesToRead(ranges: readonly LocalRange[]): LocalRange[] {
  const out: LocalRange[] = [];
  for (const { startLocal, endLocalExclusive } of [...ranges].sort((a, b) => a.startLocal.localeCompare(b.startLocal))) {
    const last = out.at(-1);
    if (last && startLocal <= last.endLocalExclusive) {
      if (endLocalExclusive > last.endLocalExclusive) last.endLocalExclusive = endLocalExclusive;
    } else out.push({ startLocal, endLocalExclusive });
  }
  return out;
}
