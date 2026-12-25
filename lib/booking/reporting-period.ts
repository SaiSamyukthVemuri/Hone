import { addDays, startOfWeek } from "./tz";

export type ReportingPeriod = "today" | "week" | "month";

export function isReportingPeriod(v: string | undefined): v is ReportingPeriod {
  return v === "today" || v === "week" || v === "month";
}

export function resolvePeriodRange(
  todayLocal: string,
  period: ReportingPeriod,
): { startLocal: string; endLocalExclusive: string; label: string } {
  if (period === "today") {
    return {
      startLocal: todayLocal,
      endLocalExclusive: addDays(todayLocal, 1),
      label: "today",
    };
  }
  if (period === "week") {
    const startLocal = startOfWeek(todayLocal);
    return {
      startLocal,
      endLocalExclusive: addDays(startLocal, 7),
      label: "this week",
    };
  }
  const startLocal = `${todayLocal.slice(0, 8)}01`;
  const [y, m] = todayLocal.split("-").map((p) => parseInt(p, 10));
  const nextMonth =
    m === 12
      ? `${y + 1}-01-01`
      : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  return { startLocal, endLocalExclusive: nextMonth, label: "this month" };
}

export const AHEAD_WEEKS = { this: "Rest of this week", next: "Next week", after: "Week after next" } as const;
export type AheadWeek = keyof typeof AHEAD_WEEKS;
export const readAheadWeek = (value: string | string[] | undefined): AheadWeek => {
  const one = Array.isArray(value) ? value[0] : value;
  return one !== undefined && Object.hasOwn(AHEAD_WEEKS, one) ? (one as AheadWeek) : "next";
};

export function aheadDays(todayLocal: string, week: AheadWeek): string[] {
  const sunday = addDays(startOfWeek(todayLocal), { this: 0, next: 7, after: 14 }[week]);
  return Array.from({ length: 7 }, (_, i) => addDays(sunday, i)).filter((day) => day >= todayLocal);
}
