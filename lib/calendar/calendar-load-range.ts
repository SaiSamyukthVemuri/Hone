import { firstOfNextMonthString } from "@/lib/booking/month-grid";
import { addDays, utcInstantFromLocal } from "@/lib/booking/tz";

export type CalendarView = "day" | "week" | "month";

export const CALENDAR_VIEWS: ReadonlyArray<CalendarView> = ["day", "week", "month"];

export function isCalendarView(raw: unknown): raw is CalendarView {
  return typeof raw === "string" && (CALENDAR_VIEWS as ReadonlyArray<string>).includes(raw);
}

export function isCalendarAnchor(raw: unknown): raw is string {
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const [y, m, d] = raw.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

export function calendarLoadRange(
  view: CalendarView,
  anchor: string,
  timezone: string,
): { startUtc: Date; endUtc: Date } {
  const endLocal =
    view === "day" ? addDays(anchor, 1) : view === "week" ? addDays(anchor, 7) : firstOfNextMonthString(anchor);
  return {
    startUtc: utcInstantFromLocal(anchor, "00:00", timezone),
    endUtc: utcInstantFromLocal(endLocal, "00:00", timezone),
  };
}
