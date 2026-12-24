export type PeriodKind = "week" | "two_weeks" | "half_month" | "month";
export type Period = { start: string; end: string };

const DAY = 86400000;
const ms = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
const iso = (n: number) => new Date(n).toISOString().slice(0, 10);

export const isDay = (d: unknown): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && iso(ms(d)) === d;
export const addDays = (d: string, n: number) => iso(ms(d) + n * DAY);
export const lastOfMonth = (d: string) => iso(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 0));

/** The studio's pay period that holds this day. Days are already the studio's own calendar days. */
export function periodOf(day: string, kind: PeriodKind, anchor: string): Period {
  if (kind === "month") return { start: `${day.slice(0, 7)}-01`, end: lastOfMonth(day) };
  if (kind === "half_month") return day.slice(8) <= "15" ? { start: `${day.slice(0, 7)}-01`, end: `${day.slice(0, 7)}-15` } : { start: `${day.slice(0, 7)}-16`, end: lastOfMonth(day) };
  const length = kind === "week" ? 7 : 14;
  const into = ((((ms(day) - ms(anchor)) / DAY) % length) + length) % length;
  const start = addDays(day, -into);
  return { start, end: addDays(start, length - 1) };
}

export function shiftPeriod(p: Period, kind: PeriodKind, anchor: string, by: -1 | 1): Period {
  return periodOf(by === 1 ? addDays(p.end, 1) : addDays(p.start, -1), kind, anchor);
}

export function periodLabel(p: Period): string {
  const f = (d: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", ...o }).format(new Date(ms(d)));
  const year = p.end.slice(0, 4);
  if (p.start.slice(8) === "01" && p.end === lastOfMonth(p.start)) return `${f(p.start, { month: "long" })} ${year}`;
  if (p.start === p.end) return `${f(p.start, { month: "short", day: "numeric" })}, ${year}`;
  const from = f(p.start, { month: "short", day: "numeric" }) + (p.start.slice(0, 4) === year ? "" : `, ${p.start.slice(0, 4)}`);
  return `${from} to ${f(p.end, { month: "short", day: "numeric" })}, ${year}`;
}
