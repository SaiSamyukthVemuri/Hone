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
