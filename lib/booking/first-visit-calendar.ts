import { addDays } from "@/lib/booking/tz";
import { firstOfMonthString, firstOfNextMonthString, firstOfPreviousMonthString, monthGridDates } from "@/lib/booking/month-grid";

export type CalendarView = "week" | "month";

export function weekRange(start: string, minDate: string, maxDate: string): { from: string; days: number } | null {
  const from = start < minDate ? minDate : start;
  if (from > maxDate) return null;
  let days = 0;
  while (days < 7 && addDays(from, days) <= maxDate) days += 1;
  return { from, days };
}

// Constraint: a month view only asks for the days of that month that fall inside the booking horizon.
export function monthRange(anchor: string, minDate: string, maxDate: string): { from: string; days: number } | null {
  const first = firstOfMonthString(anchor);
  const next = firstOfNextMonthString(anchor);
  const from = first < minDate ? minDate : first;
  if (from > maxDate || from >= next) return null;
  let days = 0;
  while (addDays(from, days) < next && addDays(from, days) <= maxDate) days += 1;
  return { from, days };
}

export function canShowPreviousMonth(anchor: string, minDate: string): boolean {
  return firstOfMonthString(anchor) > firstOfMonthString(minDate);
}

export function canShowNextMonth(anchor: string, maxDate: string): boolean {
  return firstOfNextMonthString(anchor) <= maxDate;
}

export function previousMonth(anchor: string): string {
  return firstOfPreviousMonthString(anchor);
}

export function nextMonth(anchor: string): string {
  return firstOfNextMonthString(anchor);
}

export function monthCells(anchor: string): { date: string; inMonth: boolean }[] {
  const first = firstOfMonthString(anchor);
  const next = firstOfNextMonthString(anchor);
  return monthGridDates(anchor).map((date) => ({ date, inMonth: date >= first && date < next }));
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? [parts[0]!, parts.at(-1)!] : parts;
  return letters.map((p) => p[0]!.toUpperCase()).join("") || "?";
}
