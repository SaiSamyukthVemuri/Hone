"use client";

import { useState, type ReactNode } from "react";

import { CHART_MARK, cx, FOCUS_RING } from "@/components/ui/control-base";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import type { Basis } from "@/lib/practice-finance/profitability";

function axisTop(value: number, ticks: number): number {
  if (!(value > 0)) return 1;
  const raw = value / ticks;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((x) => x >= raw - 1e-12) ?? 10 * pow;
  return Math.ceil(value / step - 1e-12) * step;
}

export const COLOR = { green: "#138466", yellow: "#d99a1e", red: "#d6484b", blue: "#4f6fca", purple: "#7a5bc2", grey: "#9aa0a6" } as const;
export const SERIES = [COLOR.blue, COLOR.green, COLOR.yellow, COLOR.purple, COLOR.red, COLOR.grey];

const BASIS: Record<Basis, { text: string; tone: StatusTone }> = {
  actual: { text: "Actual", tone: "success" },
  estimate: { text: "Estimate", tone: "warning" },
  assumption: { text: "What-if", tone: "info" },
};

export function BasisBadge({ basis }: { basis: Basis }) {
  return <StatusPill tone={BASIS[basis].tone}>{BASIS[basis].text}</StatusPill>;
}

export function Explain({ summary = "How is this calculated?", children }: { summary?: string; children: ReactNode }) {
  return (
    <details className="text-xs text-fg-muted">
      <summary className={cx("cursor-pointer select-none py-1 font-medium text-fg", FOCUS_RING)}>{summary}</summary>
      <div className="pt-1 leading-relaxed">{children}</div>
    </details>
  );
}

export function Panel({ title, aside, children, className }: { title: string; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx("flex min-w-0 flex-col gap-3 rounded-xl border border-line bg-surface p-4", className)} aria-label={title}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {aside ? <div className="text-xs text-fg-muted">{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function Sparkline({ values, color, label }: { values: ReadonlyArray<number | null>; color: string; label: string }) {
  const known = values.filter((v): v is number => v !== null);
  if (known.length < 2) return null;
  const min = Math.min(...known);
  const max = Math.max(...known);
  const d = values.map((v, i) => (v === null ? "" : `${i > 0 && values[i - 1] !== null ? "L" : "M"}${(3 + (106 * i) / Math.max(1, values.length - 1)).toFixed(1)},${(32 - (27 * (v - min)) / (max - min || 1)).toFixed(1)}`)).join(" ");
  return (
    <svg viewBox="0 0 112 36" width={112} height={36} role="img" aria-label={label} className="shrink-0">
      <path d={d} fill="none" stroke={color} strokeWidth={2.4} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

export function Progress({ shareBp, color, label }: { shareBp: number; color: string; label: string }) {
  const pct = Math.max(0, Math.min(100, shareBp / 100));
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} className="h-2.5 w-full overflow-hidden rounded-full bg-surface-sunken">
      <div className={cx("h-full w-full rounded-full", CHART_MARK)} style={{ clipPath: `inset(0 ${100 - pct}% 0 0 round 999px)`, background: color }} />
    </div>
  );
}

export type TrendDatum = { month: string; label: string; a: number | null; b: number | null };

export function TrendChart({ data, series, format, onPick }: { data: readonly TrendDatum[]; series: ReadonlyArray<{ name: string; color: string; negativeColor?: string }>; format: (cents: number) => string; onPick?: (month: string) => void }) {
  const [focus, setFocus] = useState<number>(data.length - 1);
  const vals = data.flatMap((d) => [d.a, d.b]).filter((v): v is number => v !== null);
  const top = { max: axisTop(Math.max(100, ...vals.map(Math.abs)), 4) };
  const low = Math.min(0, ...vals);
  const bottom = low < 0 ? -axisTop(-low, 2) : 0;
  const span = top.max - bottom || 1;
  const zero = (top.max / span) * 100;
  const f = data[focus] ?? data[data.length - 1];
  const bar = (v: number | null, color: string, neg?: string) => {
    if (v === null) return null;
    const above = zero - (Math.max(0, v) / span) * 100;
    const below = 100 - above - (Math.abs(v) / span) * 100;
    return <span className={cx("absolute inset-y-0 w-[38%] min-w-[4px]", CHART_MARK)} style={{ background: v < 0 && neg ? neg : color, clipPath: `inset(${above}% 0 ${below}% 0 round 4px)` }} />;
  };
  return (
    <div className="flex flex-col gap-2">
      {f ? (
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums" aria-live="polite">
          <b className="font-semibold">{f.label}</b>
          {series.map((s, i) => {
            const v = i === 0 ? f.a : f.b;
            return <span key={s.name} className="flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-full" style={{ background: s.color }} />{s.name} {v === null ? "not available" : format(v)}</span>;
          })}
        </p>
      ) : null}
      <div className="relative h-44 pl-12">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="absolute left-12 right-0 border-t border-line" style={{ top: `${i * 25}%` }}>
            <span className="absolute -left-12 -top-2 w-11 text-right text-[10px] tabular-nums text-fg-muted">{format(Math.round(top.max - (i * span) / 4)).replace(/\.00$/, "")}</span>
          </div>
        ))}
        <div className="absolute left-12 right-0 border-t border-fg-muted" style={{ top: `${zero}%` }} />
        <div className="absolute inset-0 left-12 flex">
          {data.map((d, i) => (
            <button
              key={d.month}
              type="button"
              aria-label={`${d.label}: ${series.map((s, j) => `${s.name} ${(j === 0 ? d.a : d.b) === null ? "not available" : format((j === 0 ? d.a : d.b)!)}`).join(", ")}`}
              aria-pressed={i === focus}
              onMouseEnter={() => setFocus(i)}
              onFocus={() => setFocus(i)}
              onClick={() => { setFocus(i); onPick?.(d.month); }}
              className={cx("relative flex-1 rounded-sm", FOCUS_RING, i === focus ? "bg-surface-sunken" : "")}
            >
              <span className="absolute inset-x-0 top-0 bottom-0">
                <span className="absolute inset-0 flex justify-center gap-[6%]">
                  {series.length === 1 ? bar(d.a, series[0]!.color, series[0]!.negativeColor) : (
                    <>
                      <span className="relative h-full w-[42%]">{bar(d.a, series[0]!.color, series[0]!.negativeColor)}</span>
                      <span className="relative h-full w-[42%]">{bar(d.b, series[1]!.color, series[1]!.negativeColor)}</span>
                    </>
                  )}
                </span>
              </span>
            </button>
          ))}
        </div>
      </div>
      <div className="flex pl-12 text-[10px] text-fg-muted">{data.map((d) => <span key={d.month} className="flex-1 text-center">{d.label.slice(0, 3)}</span>)}</div>
    </div>
  );
}

export function Donut({ parts, total, format, onPick, centerLabel }: { parts: ReadonlyArray<{ key: string; label: string; cents: number; color: string }>; total: number; format: (c: number) => string; onPick?: (key: string) => void; centerLabel: string }) {
  const [active, setActive] = useState<string | null>(null);
  const positive = parts.filter(p => p.cents > 0);
  const subtotal = positive.reduce((sum, p) => sum + p.cents, 0);
  let offset = 0;
  const shown = active ? parts.find((p) => p.key === active) : null;
  return (
    <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
      <div className="relative h-36 w-36 shrink-0">
        <svg viewBox="0 0 120 120" className="h-full w-full" role="img" aria-label={`${centerLabel}: ${parts.map((p) => `${p.label} ${format(p.cents)}`).join(", ")}`}>
          {subtotal > 0 ? positive.map((p) => {
            const pct = (p.cents * 100) / subtotal;
            const at = offset;
            offset += pct;
            return <circle key={p.key} className={CHART_MARK} cx={60} cy={60} r={48} fill="none" stroke={p.color} strokeWidth={active === p.key ? 16 : 12} opacity={active === null || active === p.key ? 1 : 0.25} pathLength={100} strokeDasharray={`${Math.max(0, pct - 0.5)} 100`} strokeDashoffset={-at} transform="rotate(-90 60 60)" />;
          }) : <circle cx={60} cy={60} r={48} fill="none" stroke={COLOR.grey} strokeWidth={12} opacity={0.3} />}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-[10px] text-fg-muted">{shown ? shown.cents < 0 ? "Net refund" : `${((shown.cents * 100) / subtotal).toFixed(1)}%` : centerLabel}</span>
          <b className="text-sm tabular-nums">{format(shown?.cents ?? total)}</b>
        </div>
      </div>
      <ul className="flex w-full min-w-0 flex-col">
        {parts.map((p) => (
          <li key={p.key}>
            <button type="button" onMouseEnter={() => setActive(p.key)} onMouseLeave={() => setActive(null)} onFocus={() => setActive(p.key)} onBlur={() => setActive(null)} onClick={() => onPick?.(p.key)} className={cx("flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-surface-sunken", FOCUS_RING)}>
              <span className="flex min-w-0 items-center gap-2"><i className="inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: p.color }} /><span className="truncate">{p.label}</span></span>
              <span className="tabular-nums">{format(p.cents)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function RankBars({ rows, format, color, onPick, unit = "" }: { rows: ReadonlyArray<{ key: string; label: string; value: number | null; sub?: string }>; format: (c: number) => string; color?: (i: number, v: number) => string; onPick?: (key: string) => void; unit?: string }) {
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.value ?? 0)));
  return (
    <ul className="flex flex-col gap-3">
      {rows.map((r, i) => (
        <li key={r.key}>
          <button type="button" onClick={() => onPick?.(r.key)} disabled={!onPick} className={cx("flex w-full flex-col gap-1 rounded-md text-left", onPick ? "hover:bg-surface-sunken" : "", FOCUS_RING)}>
            <span className="flex items-baseline justify-between gap-2 text-sm"><b className="font-medium">{r.label}</b><b className="tabular-nums">{r.value === null ? "Not available" : format(r.value) + unit}</b></span>
            {r.value !== null && <Progress shareBp={(Math.abs(r.value) * 10_000) / max} color={color ? color(i, r.value) : r.value < 0 ? COLOR.red : SERIES[i % SERIES.length]!} label={`${r.label} share`} />}
            {r.sub ? <span className="text-xs text-fg-muted">{r.sub}</span> : null}
          </button>
        </li>
      ))}
    </ul>
  );
}

export function Trend({ bp, goodWhenUp = true }: { bp: number | null; goodWhenUp?: boolean }) {
  if (bp === null) return <span className="text-xs text-fg-muted">No comparison</span>;
  const good = bp === 0 ? null : bp > 0 === goodWhenUp;
  const word = bp > 0 ? "Up" : bp < 0 ? "Down" : "No change";
  return (
    <StatusPill tone={good === null ? "neutral" : good ? "success" : "danger"}>
      <span aria-hidden="true">{bp > 0 ? "▲ " : bp < 0 ? "▼ " : ""}</span>{word} {bp === 0 ? "" : `${Math.abs(bp / 100).toFixed(1)}%`}
    </StatusPill>
  );
}
