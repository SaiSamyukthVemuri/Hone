import { exportRange, EXPORT_PRESET_LABEL, type ExportPreset } from "@/lib/vendor/freshbos/export-range";

export type PeriodPreset = Exclude<ExportPreset, "all">;
export const PERIOD_PRESETS: readonly PeriodPreset[] = ["this-month", "last-month", "this-quarter", "last-quarter", "this-year", "last-year", "custom"];
export const PERIOD_LABEL: Record<PeriodPreset, string> = EXPORT_PRESET_LABEL;

export type Period = { readonly start: string; readonly end: string };

export function periodFor(preset: PeriodPreset, todayLocal: string, custom: { start?: string; end?: string } = {}): Period {
  const r = exportRange(preset, todayLocal, custom);
  const start = r.start ?? todayLocal.slice(0, 8) + "01";
  const end = r.end ?? todayLocal;
  return start <= end ? { start, end } : { start: end, end: start };
}

export function previousPeriod(p: Period): Period {
  const [sy, sm] = p.start.split("-").map(Number) as [number, number];
  const [ey, em] = p.end.split("-").map(Number) as [number, number];
  const months = (ey - sy) * 12 + (em - sm) + 1;
  const startIndex = sy * 12 + (sm - 1) - months;
  const endIndex = startIndex + months - 1;
  const ym = (i: number) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
  const last = new Date(Date.UTC(Math.floor(endIndex / 12), (endIndex % 12) + 1, 0)).getUTCDate();
  return { start: `${ym(startIndex)}-01`, end: `${ym(endIndex)}-${String(last).padStart(2, "0")}` };
}

export function sameLastYear(p: Period): Period {
  const back = (d: string) => `${Number(d.slice(0, 4)) - 1}${d.slice(4)}`.replace(/-02-29$/, "-02-28");
  return { start: back(p.start), end: back(p.end) };
}

export const monthOfDate = (d: string) => d.slice(0, 7);
