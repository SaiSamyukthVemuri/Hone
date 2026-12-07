import { addDays, startOfWeek } from "./tz";

export function parseDateString(dateStr: string): {
  year: number;
  month: number;
  day: number;
} {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) {
    throw new Error(`Invalid YYYY-MM-DD date string: ${dateStr}`);
  }
  return {
    year: Number(m[1]),
    month: Number(m[2]),
    day: Number(m[3]),
  };
}

function formatYmd(year: number, month: number, day: number): string {
  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return `${year}-${mm}-${dd}`;
}

export function firstOfMonthString(dateStr: string): string {
  const { year, month } = parseDateString(dateStr);
  return formatYmd(year, month, 1);
}

export function firstOfNextMonthString(dateStr: string): string {
  const { year, month } = parseDateString(dateStr);
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  return formatYmd(nextYear, nextMonth, 1);
}

export function firstOfPreviousMonthString(dateStr: string): string {
  const { year, month } = parseDateString(dateStr);
  const prevMonth = month === 1 ? 12 : month - 1;
  const prevYear = month === 1 ? year - 1 : year;
  return formatYmd(prevYear, prevMonth, 1);
}

export function monthGridDates(dateStr: string): string[] {
  const first = firstOfMonthString(dateStr);
  const gridStart = startOfWeek(first);
  const out: string[] = [];
  let cursor = gridStart;
  for (let i = 0; i < 42; i += 1) {
    out.push(cursor);
    cursor = addDays(cursor, 1);
  }
  return out;
}

export function monthYearLabel(dateStr: string): string {
  const { year, month } = parseDateString(dateStr);
  const utc = new Date(Date.UTC(year, month - 1, 15));
  return new Intl.DateTimeFormat(undefined, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(utc);
}

export function dayOfMonth(dateStr: string): number {
  return parseDateString(dateStr).day;
}

export function isInMonth(cellDate: string, monthAnchor: string): boolean {
  const cell = parseDateString(cellDate);
  const anchor = parseDateString(monthAnchor);
  return cell.year === anchor.year && cell.month === anchor.month;
}
