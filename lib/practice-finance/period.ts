import { exportRange, EXPORT_PRESET_LABEL, type ExportPreset } from "@/lib/vendor/freshbos/export-range";

export type PeriodPreset = Exclude<ExportPreset, "all">;
export const PERIOD_PRESETS: readonly PeriodPreset[] = ["this-month", "last-month", "this-quarter", "last-quarter", "this-year", "last-year", "custom"];
export const PERIOD_LABEL: Record<PeriodPreset, string> = EXPORT_PRESET_LABEL;

export type Period = { readonly start: string; readonly end: string };

export function periodFor(preset: PeriodPreset, todayLocal: string, custom: { start?: string; end?: string } = {}): Period {
  const r = exportRange(preset, todayLocal, custom);
  const start = r.start ?? todayLocal.slice(0, 8) + "01";
  const end = preset === "this-year" || preset === "this-quarter" ? monthEnd(todayLocal.slice(0, 7)) : r.end ?? todayLocal;
  return start <= end ? { start, end } : { start: end, end: start };
}

const pad = (n: number) => String(n).padStart(2, "0");
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

export function addDaysIso(d: string, n: number): string {
  const [y, m, day] = d.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, day + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

export function monthStart(ym: string): string {
  return `${ym}-01`;
}

export function monthEnd(ym: string): string {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  return `${ym}-${pad(daysIn(y, m))}`;
}

export function isWholeMonths(p: Period): boolean {
  return p.start.endsWith("-01") && p.end === monthEnd(p.end.slice(0, 7));
}

export type MonthSegment = { readonly month: string; readonly start: string; readonly end: string; readonly wholeMonth: boolean };

export function monthSegments(p: Period): MonthSegment[] {
  const out: MonthSegment[] = [];
  let ym = p.start.slice(0, 7);
  for (let guard = 0; guard < 600 && ym <= p.end.slice(0, 7); guard += 1) {
    const s = p.start > monthStart(ym) ? p.start : monthStart(ym);
    const e = p.end < monthEnd(ym) ? p.end : monthEnd(ym);
    out.push({ month: ym, start: s, end: e, wholeMonth: s === monthStart(ym) && e === monthEnd(ym) });
    const [y, m] = ym.split("-").map(Number) as [number, number];
    ym = m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`;
  }
  return out;
}

export function previousPeriod(p: Period): Period {
  if (isWholeMonths(p)) {
    const [sy, sm] = p.start.split("-").map(Number) as [number, number];
    const [ey, em] = p.end.split("-").map(Number) as [number, number];
    const months = (ey - sy) * 12 + (em - sm) + 1;
    const startIndex = sy * 12 + (sm - 1) - months;
    const endIndex = startIndex + months - 1;
    const ym = (i: number) => `${Math.floor(i / 12)}-${pad((i % 12) + 1)}`;
    return { start: monthStart(ym(startIndex)), end: monthEnd(ym(endIndex)) };
  }
  const days = Math.round((Date.parse(`${p.end}T00:00:00Z`) - Date.parse(`${p.start}T00:00:00Z`)) / 86_400_000) + 1;
  const end = addDaysIso(p.start, -1);
  return { start: addDaysIso(end, -(days - 1)), end };
}

const datesLastYear = (p: Period): Period => {
  const back = (d: string) => `${Number(d.slice(0, 4)) - 1}${d.slice(4)}`.replace(/-02-29$/, "-02-28");
  return { start: back(p.start), end: back(p.end) };
};

export function sameLastYear(p: Period): Period {
  const shifted = datesLastYear(p);
  return isWholeMonths(p) ? { start: shifted.start, end: monthEnd(shifted.end.slice(0, 7)) } : shifted;
}

export type Comparison = { readonly current: Period; readonly previous: Period; readonly lastYear: Period };

export const finishedComparison = (p: Period): Comparison => ({ current: p, previous: previousPeriod(p), lastYear: sameLastYear(p) });

// Constraint: a running period is compared only up to today, on the same dates Analytics uses.
export function comparisonFor(preset: PeriodPreset, period: Period, todayLocal: string): Comparison | null {
  if (todayLocal < period.start) return null;
  if (todayLocal > period.end) return finishedComparison(period);
  const current = { start: period.start, end: todayLocal };
  const lastYear = datesLastYear(current);
  if (preset === "this-year") return { current, previous: lastYear, lastYear };
  const days = Math.round((Date.parse(`${todayLocal}T00:00:00Z`) - Date.parse(`${period.start}T00:00:00Z`)) / 86_400_000) + 1;
  const dayBefore = addDaysIso(period.start, -1);
  const start = preset === "this-quarter" ? periodFor("last-quarter", todayLocal).start : isWholeMonths(period) ? previousPeriod(period).start : addDaysIso(period.start, -days);
  const end = addDaysIso(start, days - 1);
  return { current, previous: { start, end: end < dayBefore ? end : dayBefore }, lastYear };
}

export const monthOfDate = (d: string) => d.slice(0, 7);
