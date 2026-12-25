import { addDays, localDateString, utcInstantFromLocal } from "@/lib/booking/tz";

// Constraint: every Admin figure uses whole days in one zone, so two pages never split a day differently.
export const REPORT_TIME_ZONE = "America/Toronto";

export const PERIODS = [
  { key: "today", label: "Today" },
  { key: "7d", label: "Last 7 days" },
  { key: "30d", label: "Last 30 days" },
  { key: "mtd", label: "Month to date" },
  { key: "last-month", label: "Previous month" },
  { key: "qtd", label: "Quarter to date" },
  { key: "ytd", label: "Year to date" },
  { key: "custom", label: "Custom range" },
] as const;
export type PeriodKey = (typeof PERIODS)[number]["key"];
export type DayRange = { from: string; to: string };
export type Period = DayRange & { key: PeriodKey; label: string; before: DayRange };
export type Filters = { period: Period; currency: string };
export type RawParams = Record<string, string | string[] | undefined>;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const FIRST_DAY = "2025-01-01";

export const dayOf = (iso: string): string => localDateString(new Date(iso), REPORT_TIME_ZONE);
export const startOfDay = (day: string): number => utcInstantFromLocal(day, "00:00", REPORT_TIME_ZONE).getTime();
export const endOfDay = (day: string): number => startOfDay(addDays(day, 1));
export const daysIn = ({ from, to }: DayRange): number => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
export const isDay = (value: string): boolean => DAY.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

const lastOfMonth = (month: string) => { const [y, m] = month.split("-").map(Number); return new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10); };
export function shiftMonths(day: string, by: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const month = new Date(Date.UTC(y!, m! - 1 + by, 1)).toISOString().slice(0, 7);
  const last = lastOfMonth(month);
  const same = `${month}-${String(d).padStart(2, "0")}`;
  return same > last ? last : same;
}
const daysBefore = (range: DayRange): DayRange => ({ from: addDays(range.from, -daysIn(range)), to: addDays(range.from, -1) });
const monthsBefore = (range: DayRange, by: number): DayRange => ({ from: shiftMonths(range.from, -by), to: shiftMonths(range.to, -by) });

export function periodOf(key: PeriodKey, today: string, custom?: DayRange): Period {
  const label = PERIODS.find((p) => p.key === key)!.label;
  const make = (range: DayRange, before: DayRange): Period => ({ key, label, ...range, before });
  const month = today.slice(0, 7) + "-01";
  switch (key) {
    case "today": { const r = { from: today, to: today }; return make(r, daysBefore(r)); }
    case "7d": { const r = { from: addDays(today, -6), to: today }; return make(r, daysBefore(r)); }
    case "30d": { const r = { from: addDays(today, -29), to: today }; return make(r, daysBefore(r)); }
    case "mtd": { const r = { from: month, to: today }; return make(r, monthsBefore(r, 1)); }
    case "last-month": {
      const from = shiftMonths(month, -1);
      const earlier = shiftMonths(month, -2);
      return make({ from, to: lastOfMonth(from.slice(0, 7)) }, { from: earlier, to: lastOfMonth(earlier.slice(0, 7)) });
    }
    case "qtd": {
      const quarter = Math.floor((Number(today.slice(5, 7)) - 1) / 3) * 3 + 1;
      const r = { from: `${today.slice(0, 4)}-${String(quarter).padStart(2, "0")}-01`, to: today };
      return make(r, monthsBefore(r, 3));
    }
    case "ytd": { const r = { from: today.slice(0, 4) + "-01-01", to: today }; return make(r, monthsBefore(r, 12)); }
    case "custom": return custom ? make(custom, daysBefore(custom)) : periodOf("mtd", today);
  }
}

export const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

// Constraint: a broken address falls back to month to date in USD; it never throws and never widens a read.
export function readFilters(params: RawParams, now: Date): Filters {
  const today = dayOf(now.toISOString());
  const currency = /^[A-Z]{3}$/.test(one(params.currency)) ? one(params.currency) : "USD";
  const key = PERIODS.find((p) => p.key === one(params.period))?.key ?? "mtd";
  if (key !== "custom") return { period: periodOf(key, today), currency };
  const from = one(params.from);
  const to = one(params.to) > today ? today : one(params.to);
  const usable = isDay(from) && isDay(to) && from <= to && from >= FIRST_DAY;
  return { period: usable ? periodOf("custom", today, { from, to }) : periodOf("mtd", today), currency };
}

export function filterQuery({ period, currency }: Filters, extra: Record<string, string | undefined> = {}): string {
  const q = new URLSearchParams();
  if (period.key !== "mtd") q.set("period", period.key);
  if (period.key === "custom") { q.set("from", period.from); q.set("to", period.to); }
  if (currency !== "USD") q.set("currency", currency);
  for (const [name, value] of Object.entries(extra)) if (value) q.set(name, value);
  const text = q.toString();
  return text ? "?" + text : "";
}

const parts = (day: string) => ({ y: day.slice(0, 4), m: Number(day.slice(5, 7)) - 1, d: Number(day.slice(8)) });
export const shortDay = (day: string) => { const { m, d } = parts(day); return `${MONTHS[m]} ${d}`; };
export const dated = (iso: string) => { const day = dayOf(iso); return `${shortDay(day)}, ${day.slice(0, 4)}`; };
export const fullDay = (day: string) => { const { y, m, d } = parts(day); return `${LONG[m]} ${d}, ${y}`; };
export const monthName = (day: string) => LONG[parts(day).m]!;
export const shortMonth = (day: string) => MONTHS[parts(day).m]!;
export function shortRange({ from, to }: DayRange): string {
  if (from === to) return shortDay(from);
  return from.slice(0, 7) === to.slice(0, 7) ? `${shortDay(from)}–${parts(to).d}` : `${shortDay(from)} – ${shortDay(to)}`;
}
export function longRange({ from, to }: DayRange, withYear = true): string {
  const a = parts(from);
  const b = parts(to);
  const year = withYear ? `, ${b.y}` : "";
  if (from === to) return `${LONG[a.m]} ${a.d}${year}`;
  if (a.y !== b.y) return `${LONG[a.m]} ${a.d}, ${a.y} – ${LONG[b.m]} ${b.d}, ${b.y}`;
  return a.m === b.m ? `${LONG[a.m]} ${a.d}–${b.d}${year}` : `${LONG[a.m]} ${a.d} – ${LONG[b.m]} ${b.d}${year}`;
}

export const VIEWS = ["period", "days", "months", "years"] as const;
export type View = (typeof VIEWS)[number];
export const readView = (value: string | string[] | undefined): View => VIEWS.find((v) => v === one(value)) ?? "period";
export type Bucket = DayRange & { label: string; name: string };
const BLOCK = 6;
const LONGEST_IN_BLOCKS = 31;
const LONGEST_IN_DAYS = 92;

export function bucketsOf(period: DayRange, view: View): Bucket[] {
  const days = daysIn(period);
  if (view === "years") return Array.from({ length: 5 }, (_, i) => String(Number(period.to.slice(0, 4)) - 4 + i))
    .map((y) => ({ from: y + "-01-01", to: y + "-12-31" < period.to ? y + "-12-31" : period.to, label: y, name: y }));
  if (view === "months" || (view === "period" && days > LONGEST_IN_BLOCKS)) {
    const last = period.to.slice(0, 7) + "-01";
    const first = view === "months" ? shiftMonths(last, -11) : period.from.slice(0, 7) + "-01";
    const list: Bucket[] = [];
    for (let m = first; m <= last; m = shiftMonths(m, 1)) {
      const from = view === "period" && m < period.from ? period.from : m;
      const end = lastOfMonth(m.slice(0, 7));
      const to = end > period.to ? period.to : end;
      list.push({ from, to, label: shortMonth(m), name: `${monthName(m)} ${m.slice(0, 4)}` });
    }
    return list;
  }
  const step = view === "days" || days <= 7 ? 1 : BLOCK;
  const start = view === "days" && days > LONGEST_IN_DAYS ? addDays(period.to, 1 - LONGEST_IN_DAYS) : period.from;
  const list: Bucket[] = [];
  for (let from = start; from <= period.to; from = addDays(from, step)) {
    const end = addDays(from, step - 1);
    const range = { from, to: end > period.to ? period.to : end };
    const text = shortRange(range);
    list.push({ ...range, label: list.length > 0 && from.slice(0, 7) === list[0]!.from.slice(0, 7) ? text.replace(/^\w+ /, "") : text, name: text });
  }
  return list;
}
