/**
 * @license MIT
 * Vendored from Freshbos (https://github.com/wesbos/freshbos) at commit 80e65030bbfa26f36030f5687bbed747009303db,
 * file src/server/recurring/recurring.ts. MIT License, Copyright (c) 2026 Freshbos contributors.
 * See lib/vendor/freshbos/LICENSE. Changes from upstream: excerpt of the pure schedule functions (parseISO, iso,
 * daysInMonth, addDays, addMonths, FREQUENCY_LABELS, parseFrequency, nextIssueDate, Schedule, scheduleFinished,
 * scheduleLive, scheduleAnchorDay, datesDue) and MAX_CATCH_UP, verbatim. The Durable Object alarm, database and
 * invoice code in the same file is not copied.
 */
/* eslint-disable hone-comments/no-comments -- upstream source kept verbatim; see lib/vendor/freshbos/UPSTREAM.md */
const MAX_CATCH_UP = 24;

function parseISO(date: string): { y: number; m: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  return m ? { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) } : null;
}

function iso(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function addDays(date: string, days: number): string {
  const p = parseISO(date);
  if (!p) return date;
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d + days));
  return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** Adds months, keeping `anchorDay` (the template's day of month) and clamping to short months. */
export function addMonths(date: string, months: number, anchorDay?: number): string {
  const p = parseISO(date);
  if (!p) return date;
  const total = p.y * 12 + (p.m - 1) + months;
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  return iso(y, m, Math.min(anchorDay ?? p.d, daysInMonth(y, m)));
}

/** Parses a FreshBooks frequency ("m", "2w", "3m", "y", "14d"). Null when it isn't one. */
const FREQUENCY_LABELS: Record<string, string> = {
  daily: "d",
  weekly: "w",
  "every 2 weeks": "2w",
  biweekly: "2w",
  "every 4 weeks": "4w",
  monthly: "m",
  "every 2 months": "2m",
  quarterly: "3m",
  "every 6 months": "6m",
  "semi-annually": "6m",
  yearly: "y",
  annually: "y",
  "every 2 years": "2y",
};

export function parseFrequency(
  frequency: string | null | undefined,
): { count: number; unit: "d" | "w" | "m" | "y" } | null {
  const trimmed = (frequency ?? "").trim();
  const code = FREQUENCY_LABELS[trimmed.toLowerCase()] ?? trimmed;
  const m = /^(\d*)\s*([dwmy])$/i.exec(code);
  if (!m) return null;
  const count = Number(m[1] || 1);
  if (!Number.isFinite(count) || count < 1 || count > 366) return null;
  return { count, unit: m[2].toLowerCase() as "d" | "w" | "m" | "y" };
}

/** The issue date after `date` for a frequency. Monthly and yearly keep the template's day. */
export function nextIssueDate(
  date: string,
  frequency: string | null | undefined,
  anchorDay?: number,
): string | null {
  const f = parseFrequency(frequency);
  if (!f) return null;
  if (f.unit === "d") return addDays(date, f.count);
  if (f.unit === "w") return addDays(date, 7 * f.count);
  return addMonths(date, f.unit === "m" ? f.count : 12 * f.count, anchorDay);
}

/** The schedule part of any recurring template. */
export type Schedule = {
  nextDate: string | null;
  frequency: string | null;
  /** Day of the month monthly and yearly schedules keep (defaults to the next date's day). */
  anchorDay?: number | null;
  /** How many have been created so far, and how many in total (0 = until stopped). */
  occurrences?: number | null;
  totalOccurrences?: number | null;
  /** Last date anything may be created on (inclusive), or null for no end date. */
  endDate?: string | null;
};

/** True when the schedule has an end and has reached it after `created` occurrences / at `next`. */
export function scheduleFinished(s: Schedule, created: number, next: string | null): boolean {
  const total = s.totalOccurrences ?? 0;
  if (total > 0 && created >= total) return true;
  if (!next) return true;
  return Boolean(s.endDate && parseISO(s.endDate) && next > s.endDate);
}

/** Whether a schedule still has a next date to act on (ignores status, which each kind keeps). */
export function scheduleLive(s: Schedule): boolean {
  if (!s.nextDate || !parseISO(s.nextDate)) return false;
  if (!parseFrequency(s.frequency)) return false;
  return !scheduleFinished(s, s.occurrences ?? 0, s.nextDate);
}

export function scheduleAnchorDay(s: Schedule): number | undefined {
  return Number(s.anchorDay) || parseISO(s.nextDate ?? "")?.d;
}

/**
 * Every date due by `today` (oldest first, at most `max`, never past the schedule's end), the
 * date after them, and whether the schedule ends once those dates are created.
 */
export function datesDue(
  s: Schedule,
  today: string,
  max = MAX_CATCH_UP,
): { dates: string[]; next: string | null; finished: boolean } {
  const anchorDay = scheduleAnchorDay(s);
  const created = s.occurrences ?? 0;
  const dates: string[] = [];
  let next: string | null = s.nextDate;
  while (
    next &&
    next <= today &&
    dates.length < max &&
    !scheduleFinished(s, created + dates.length, next)
  ) {
    dates.push(next);
    next = nextIssueDate(next, s.frequency, anchorDay);
  }
  return { dates, next, finished: scheduleFinished(s, created + dates.length, next) };
}
