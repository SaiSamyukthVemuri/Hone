"use client";

import { useState } from "react";

import { PendingContainerLink } from "@/components/pending-link";
import { CHART_MARK, FOCUS_RING, UI_TRANSITION, cx } from "@/components/ui/control-base";
import { DataDot } from "@/components/ui/data-dot";
import { DATA_COLOR, type DataTone } from "@/components/ui/data-tone";
import { niceAxis } from "@/lib/business-analytics/chart-geometry";

import { chartFormatter, type ChartFormat } from "./chart-format";

export type TrendSeries = { name: string; tone: DataTone; negativeTone?: DataTone; scheduled?: true };
export type TrendPoint = { key: string; label: string; tick?: string; values: ReadonlyArray<number | null>; href?: string };

const TICK_CHAR_PX = 6;
const UNKNOWN_COLUMN = "bg-[repeating-linear-gradient(135deg,var(--color-line)_0_1px,transparent_1px_6px)]";

export const scheduledFill = (color: string) => `repeating-linear-gradient(135deg, ${color} 0 2px, color-mix(in srgb, ${color} 22%, transparent) 2px 6px)`;

function Bar({ value, series, zero, span }: { value: number | null; series: TrendSeries; zero: number; span: number }) {
  if (value === null) return null;
  const above = zero - (Math.max(0, value) / span) * 100;
  const below = 100 - above - (Math.abs(value) / span) * 100;
  const color = DATA_COLOR[value < 0 ? (series.negativeTone ?? series.tone) : series.tone];
  return (
    <span
      data-bar={series.name}
      data-scheduled={series.scheduled}
      className={cx("absolute inset-y-0 w-[38%] min-w-[4px]", CHART_MARK)}
      style={{ background: series.scheduled ? scheduledFill(color) : color, clipPath: `inset(${above}% 0 ${below}% 0 round 4px)` }}
    />
  );
}

export function TrendChart({
  data,
  series,
  format,
  onPick,
}: {
  data: readonly TrendPoint[];
  series: readonly TrendSeries[];
  format: ChartFormat;
  onPick?: (key: string) => void;
}) {
  const [focus, setFocus] = useState<number>(data.length - 1);
  const text = chartFormatter(format);
  const shown = (v: number | null | undefined) => (v === null || v === undefined ? "not available" : text(v));
  const known = data.flatMap((d) => d.values.slice(0, series.length)).filter((v): v is number => v !== null);
  const counts = typeof format === "object" && "one" in format;
  const most = Math.max(0, ...known.map(Math.abs));
  const top = counts ? 4 * Math.ceil(Math.max(1, most) / 4) : niceAxis(Math.max(100, most), 4).max;
  const low = Math.min(0, ...known);
  const span = top + (low < 0 ? niceAxis(-low, 2).max : 0);
  const zero = (top / span) * 100;
  const ticks = [0, 1, 2, 3, 4].map((i) => Math.round(top - (i * span) / 4)).map((v) => (counts ? String(v) : text(v).replace(/\.00$/, "")));
  const gutter = Math.max(48, Math.max(...ticks.map((t) => t.length)) * TICK_CHAR_PX + 6);
  const at = data[focus] ?? data[data.length - 1];
  return (
    <div className="flex flex-col gap-2">
      {at ? (
        <p data-chart-readout="" className="flex min-h-9 flex-wrap content-start gap-x-4 gap-y-1 text-xs tabular-nums sm:min-h-4">
          <b className="font-semibold">{at.label}</b>
          {series.map((s, i) => (
            <span key={s.name} className="flex items-center gap-1"><DataDot tone={s.tone} />{s.name} {shown(at.values[i])}</span>
          ))}
        </p>
      ) : null}
      <div className="relative h-44">
        {ticks.map((t, i) => (
          <div key={i} className="absolute right-0 border-t border-line" style={{ top: `${i * 25}%`, left: gutter }}>
            <span className="absolute -top-2 right-full whitespace-nowrap pr-1 text-right text-[10px] tabular-nums text-fg-muted">{t}</span>
          </div>
        ))}
        <div className="absolute right-0 border-t border-fg-muted" style={{ top: `${zero}%`, left: gutter }} />
        <div className="absolute inset-0 flex" style={{ left: gutter }}>
          {data.map((d, i) => {
            const answer = {
              "aria-label": `${d.label}: ${series.map((s, j) => `${s.name} ${shown(d.values[j])}`).join(", ")}`,
              onMouseEnter: () => setFocus(i),
              onFocus: () => setFocus(i),
              className: cx(
                "relative flex-1 rounded-sm",
                FOCUS_RING,
                UI_TRANSITION,
                i === focus && "bg-surface-sunken",
                series.every((_, j) => (d.values[j] ?? null) === null) && UNKNOWN_COLUMN,
              ),
            };
            const bars = (
              <span className="absolute inset-0 flex justify-center gap-[6%]">
                {series.map((s, j) => (
                  <span key={j} className={cx("relative h-full", series.length === 1 ? "flex w-full justify-center" : "w-[42%]")}>
                    <Bar value={d.values[j] ?? null} series={s} zero={zero} span={span} />
                  </span>
                ))}
              </span>
            );
            return d.href !== undefined ? (
              <PendingContainerLink key={d.key} href={d.href} {...answer}>{bars}</PendingContainerLink>
            ) : (
              <button key={d.key} type="button" aria-pressed={i === focus} onClick={() => { setFocus(i); onPick?.(d.key); }} {...answer}>{bars}</button>
            );
          })}
        </div>
      </div>
      <div aria-hidden="true" className="flex text-[10px] text-fg-muted" style={{ paddingLeft: gutter }}>
        {data.map((d) => <span key={d.key} className="min-w-0 flex-1 text-center">{d.tick ?? d.label}</span>)}
      </div>
    </div>
  );
}
