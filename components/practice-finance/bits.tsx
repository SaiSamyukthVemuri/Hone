"use client";

import type { ReactNode } from "react";

import { CONTROL_MIN_TOUCH, FOCUS_RING, cx } from "@/components/ui/control-base";
import { PERIOD_LABEL, PERIOD_PRESETS, type PeriodPreset } from "@/lib/practice-finance/period";
import { shortDate } from "@/lib/practice-finance/format";

export function PeriodPicker({
  preset,
  onPreset,
  custom,
  onCustom,
  start,
  end,
  min,
  max,
}: {
  preset: PeriodPreset;
  onPreset: (p: PeriodPreset) => void;
  custom: { start: string; end: string };
  onCustom: (c: { start: string; end: string }) => void;
  start: string;
  end: string;
  min?: string;
  max?: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="pf-period">Reporting period</label>
        <select
          id="pf-period"
          value={preset}
          onChange={(e) => onPreset(e.target.value as PeriodPreset)}
          className={cx("rounded-md border border-line-strong bg-surface px-3 text-sm text-fg", CONTROL_MIN_TOUCH, FOCUS_RING)}
        >
          {PERIOD_PRESETS.map((p) => (
            <option key={p} value={p}>{PERIOD_LABEL[p]}</option>
          ))}
        </select>
        {preset === "custom" ? (
          <>
            <label className="flex items-center gap-1 text-sm text-fg">
              From
              <input type="date" min={min} max={max} value={custom.start} onChange={(e) => onCustom({ ...custom, start: e.target.value })} className={cx("rounded-md border border-line-strong bg-surface px-2 text-sm", CONTROL_MIN_TOUCH, FOCUS_RING)} />
            </label>
            <label className="flex items-center gap-1 text-sm text-fg">
              To
              <input type="date" min={min} max={max} value={custom.end} onChange={(e) => onCustom({ ...custom, end: e.target.value })} className={cx("rounded-md border border-line-strong bg-surface px-2 text-sm", CONTROL_MIN_TOUCH, FOCUS_RING)} />
            </label>
          </>
        ) : null}
      </div>
      <p className="text-xs text-fg-muted">{shortDate(start)} to {shortDate(end)}</p>
    </div>
  );
}

export function Figure({ label, value, note, tone = "default" }: { label: string; value: string; note?: ReactNode; tone?: "default" | "good" | "bad" }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-line bg-surface px-4 py-3">
      <span className="text-xs text-fg-muted">{label}</span>
      <span className={cx("text-2xl font-semibold tabular-nums tracking-tight", tone === "bad" ? "text-danger-fg" : "text-fg")}>{value}</span>
      {note ? <span className="text-xs text-fg-muted">{note}</span> : null}
    </div>
  );
}

export function Change({ bp, goodWhenUp = true }: { bp: number | null; goodWhenUp?: boolean }) {
  if (bp === null) return <span>No earlier figure to compare</span>;
  const up = bp > 0;
  const good = bp === 0 ? null : up === goodWhenUp;
  return (
    <span className={good === null ? "" : good ? "text-success-fg" : "text-danger-fg"}>
      {up ? "Up" : bp < 0 ? "Down" : "No change"} {bp === 0 ? "" : `${Math.abs(bp / 100).toFixed(1)}%`} on the period before
    </span>
  );
}

export function MonthsLoading() {
  return <p role="status" className="text-sm text-fg-muted">Loading the earlier months. The totals for these dates show when all of them are here.</p>;
}

export function Notice({ children, tone = "info" }: { children: ReactNode; tone?: "info" | "warning" }) {
  return (
    <p className={cx("rounded-md border px-3 py-2 text-sm", tone === "warning" ? "border-warning-fg/25 bg-warning-surface text-warning-fg" : "border-line bg-surface-sunken text-fg")}>
      {children}
    </p>
  );
}
