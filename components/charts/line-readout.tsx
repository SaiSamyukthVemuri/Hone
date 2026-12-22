"use client";

import { useState, type PointerEvent, type ReactNode } from "react";

import { DATA_COLOR, type DataTone } from "@/components/ui/data-tone";

export type ReadoutSeries = { name: string; dashed?: boolean; tone?: DataTone };
export type ReadoutPoint = { key: string; label: string; x: number; values: ReadonlyArray<{ text: string; y: number | null }> };

export function LineMark({ dashed = false, tone }: { dashed?: boolean; tone?: DataTone }) {
  return (
    <svg width="22" height="8" aria-hidden="true" className="shrink-0">
      <line x1="0" x2="22" y1="4" y2="4" className={dashed ? "stroke-data-neutral" : "stroke-fg"} style={tone ? { stroke: DATA_COLOR[tone] } : undefined} strokeWidth="2.5" strokeDasharray={dashed ? "5 3" : undefined} />
    </svg>
  );
}

export function LineReadout({
  label,
  series,
  points,
  plot,
  children,
}: {
  label: string;
  series: readonly ReadoutSeries[];
  points: readonly ReadoutPoint[];
  plot: { left: number; right: number; top: number; bottom: number };
  children: ReactNode;
}) {
  const [focus, setFocus] = useState(points.length - 1);
  const index = Math.min(Math.max(0, focus), points.length - 1);
  const at = points[index];
  if (!at) return <>{children}</>;

  function follow(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    if (!box.width) return;
    const x = ((event.clientX - box.left) / box.width) * 100;
    let nearest = 0;
    points.forEach((p, i) => {
      if (Math.abs(p.x - x) < Math.abs(points[nearest]!.x - x)) nearest = i;
    });
    setFocus(nearest);
  }

  return (
    <div className="space-y-3">
      <p data-chart-readout="" className="flex flex-col gap-x-4 gap-y-1 text-xs tabular-nums sm:flex-row sm:flex-wrap">
        <b className="font-semibold">{at.label}</b>
        {series.map((s, i) => (
          <span key={s.name} className="flex items-center gap-2"><LineMark dashed={s.dashed} tone={s.tone} /><span><span className="text-fg-muted">{s.name}</span> <b className="font-medium">{at.values[i]?.text}</b></span></span>
        ))}
      </p>
      <div className="relative touch-pan-y" onPointerMove={follow} onPointerDown={follow}>
        {children}
        <input
          type="range"
          min={0}
          max={points.length - 1}
          step={1}
          value={index}
          onChange={(e) => setFocus(Number(e.target.value))}
          aria-label={label}
          aria-valuetext={`${at.label}: ${series.map((s, i) => `${s.name} ${at.values[i]?.text}`).join(", ")}`}
          className="peer pointer-events-none absolute inset-0 m-0 h-full w-full opacity-0 print:hidden"
        />
        <span aria-hidden="true" className="pointer-events-none absolute rounded-sm outline-focus-ring peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2" style={{ left: `${plot.left}%`, right: `${plot.right}%`, top: `${plot.top}%`, bottom: `${plot.bottom}%` }} />
        <span aria-hidden="true" data-chart-guide="" className="pointer-events-none absolute w-px bg-line-strong print:hidden" style={{ left: `${at.x}%`, top: `${plot.top}%`, bottom: `${plot.bottom}%` }} />
        {at.values.map((v, i) => v.y === null ? null : (
          <span key={i} aria-hidden="true" className={`pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-surface print:hidden ${series[i]?.dashed ? "bg-data-neutral" : "bg-fg"}`} style={{ left: `${at.x}%`, top: `${v.y}%`, background: series[i]?.tone ? DATA_COLOR[series[i].tone] : undefined }} />
        ))}
      </div>
    </div>
  );
}
