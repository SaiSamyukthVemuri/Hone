"use client";

import { useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { moneyText, percentText } from "@/lib/admin/business/format";
import { SERIES, Swatch } from "./kit";

const STEPS = [1, 2, 5, 6, 10];
export function scaleOf(max: number): number[] {
  const raw = Math.max(max, 300) / 3;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = STEPS.map((s) => s * power).find((s) => s >= raw - 0.001)!;
  return [0, step, step * 2, step * 3];
}
const axisText = (cents: number, step: number) => (step >= 100_000 ? (cents === 0 ? "$0" : `$${cents / 100_000}k`) : `$${cents / 100}`);

export type RunningPoint = { day: string; tick: string | null; now: number; before: number | null };
export function RunningChart({ points, name, beforeName, label }: { points: RunningPoint[]; name: string; beforeName: string; label: string }) {
  const [at, setAt] = useState<number | null>(null);
  const ticks = scaleOf(Math.max(...points.flatMap((p) => [p.now, p.before ?? 0])));
  const top = ticks[3]!;
  const x = (i: number) => (points.length < 2 ? 50 : (i / (points.length - 1)) * 100);
  const y = (v: number) => 100 - (Math.max(0, v) / top) * 100;
  const line = (pick: (p: RunningPoint) => number | null) => points.flatMap((p, i) => { const v = pick(p); return v === null ? [] : [`${x(i).toFixed(2)},${y(v).toFixed(2)}`]; }).join(" ");
  const last = points.at(-1)!;
  const shown = at === null ? null : points[at]!;
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    setAt(Math.max(0, Math.min(points.length - 1, Math.round(((event.clientX - box.left) / box.width) * (points.length - 1)))));
  };
  const keys = (event: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    setAt(Math.max(0, Math.min(points.length - 1, (at ?? points.length - 1) + step)));
  };
  const nowEnd = y(last.now);
  const beforeEnd = last.before === null ? null : y(last.before);
  const apart = beforeEnd === null || Math.abs(beforeEnd - nowEnd) > 14 ? 0 : beforeEnd >= nowEnd ? 5 : -5;
  const END = "admin-mono absolute right-0 -translate-y-1/2 text-xs sm:-right-3 sm:text-[0.8125rem]";
  return (
    <figure className="m-0">
      <figcaption className="flex min-h-6 flex-wrap items-center gap-x-11 text-[0.8125rem] leading-6 text-fg-muted">
        <span className="flex items-center gap-2"><Swatch color="blue" />{name}</span>
        <span className="flex items-center gap-2"><Swatch color="grey" />{beforeName}</span>
        <span role="status" className="admin-mono ml-auto text-xs text-fg">{shown ? `${shown.day}: ${moneyText(shown.now)}${shown.before === null ? "" : `, before ${moneyText(shown.before)}`}` : ""}</span>
      </figcaption>
      <div className="mt-[0.875rem] flex gap-3">
        <div aria-hidden="true" className="admin-mono relative w-9 shrink-0 text-right text-xs leading-4 text-fg-muted sm:ml-3">{ticks.map((t) => <span key={t} className="absolute right-0 -translate-y-1/2" style={{ top: `${y(t)}%` }}>{axisText(t, ticks[1]!)}</span>)}</div>
        <div className="relative h-[10.125rem] flex-1">
          {ticks.map((t) => <span key={t} aria-hidden="true" className="absolute inset-x-0 h-px bg-line" style={{ top: `${y(t)}%` }} />)}
          <div className={cx("absolute inset-y-0 left-0 right-[3.75rem] touch-pan-y sm:right-14", FOCUS_RING)} tabIndex={0} role="img" aria-label={label} onPointerMove={move} onPointerDown={move} onPointerLeave={() => setAt(null)} onKeyDown={keys} onBlur={() => setAt(null)}>
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="size-full overflow-visible">
              <polyline points={line((p) => p.before)} fill="none" stroke={SERIES.grey} strokeWidth={2} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
              <polyline points={line((p) => p.now)} fill="none" stroke={SERIES.blue} strokeWidth={3} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
              {at === null ? null : <line x1={x(at)} x2={x(at)} y1={0} y2={100} stroke="var(--color-fg-muted)" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
            </svg>
            {beforeEnd === null ? null : <Dot x={x(points.length - 1)} y={beforeEnd} color={SERIES.grey} />}
            <Dot x={x(points.length - 1)} y={nowEnd} color={SERIES.blue} />
          </div>
          <span aria-hidden="true" className={END} style={{ top: `${nowEnd - apart}%`, color: SERIES.blue }}>{moneyText(last.now)}</span>
          {beforeEnd === null ? null : <span aria-hidden="true" className={cx(END, "text-fg-muted")} style={{ top: `${beforeEnd + apart}%` }}>{moneyText(last.before!)}</span>}
        </div>
      </div>
      <div aria-hidden="true" className="admin-mono relative ml-12 mr-[3.75rem] mt-2 h-5 text-xs leading-5 text-fg-muted sm:ml-[3.75rem] sm:mr-14">
        {points.map((p, i) => (p.tick ? <span key={p.day} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${x(i)}%` }}>{p.tick}</span> : null))}
      </div>
    </figure>
  );
}
function Dot({ x, y, color }: { x: number; y: number; color: string }) {
  return <span aria-hidden="true" className="absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full" style={{ left: `${x}%`, top: `${y}%`, backgroundColor: color }} />;
}

export type RingPart = { key: string; label: string; value: number; color: "green" | "orange" };
const GAP = 0.9;
export function Ring({ parts, total, unit }: { parts: RingPart[]; total: number; unit: string }) {
  const drawn = parts.filter((p) => p.value > 0);
  const all = drawn.reduce((sum, p) => sum + p.value, 0);
  const gap = drawn.length > 1 ? GAP : 0;
  const arcs = drawn.map((p, i) => ({ ...p, share: (p.value / all) * 100, from: (drawn.slice(0, i).reduce((sum, q) => sum + q.value, 0) / all) * 100 }));
  return (
    <div className="relative size-[8.5rem] shrink-0">
      <svg viewBox="0 0 136 136" role="img" aria-label={`${total} ${unit}: ${parts.map((p) => `${p.label} ${p.value}`).join(", ")}`} className="size-full -rotate-90">
        {arcs.length === 0 ? <circle cx={68} cy={68} r={59.5} fill="none" stroke="var(--color-line)" strokeWidth={17} /> : arcs.map((p) => (
          <circle key={p.key} cx={68} cy={68} r={59.5} fill="none" stroke={SERIES[p.color]} strokeWidth={17} pathLength={100} strokeDasharray={`${Math.max(0.5, p.share - gap)} 100`} strokeDashoffset={-p.from - gap / 2} />
        ))}
      </svg>
      <div aria-hidden="true" className="absolute inset-0 flex flex-col items-center justify-center pt-1">
        <span className="text-[1.8125rem] font-bold leading-8 tracking-tight">{total}</span>
        <span className="text-[0.8125rem] leading-5 text-fg-muted">{unit}</span>
      </div>
    </div>
  );
}

export type SourceBar = { key: string; label: string; name: string; note: string; subscription: number | null; fees: number | null; total: number | null; missing: number; beforeName: string | null; change: number | null };
const PLOT = 10.6875;
const centsText = (cents: number | null) => (cents === null ? "Unknown" : moneyText(cents));
export function SourceBreakdown({ bars, controls }: { bars: SourceBar[]; controls: ReactNode }) {
  const [picked, setPicked] = useState(bars.length - 1);
  const at = Math.min(picked, bars.length - 1);
  const bar = bars[at]!;
  const ticks = scaleOf(Math.max(...bars.map((b) => Math.max(0, b.subscription ?? 0) + Math.max(0, b.fees ?? 0))));
  const top = ticks[3]!;
  const crowded = bars.length > 8;
  const lines: [string, string, string][] = [
    ["Subscriptions", centsText(bar.subscription), "text-[1.0625rem]"], ["Platform fees", centsText(bar.fees), "text-[1.0625rem]"],
    [bar.beforeName ? `Change from ${bar.beforeName}` : "Change", bar.change === null ? "Nothing to compare" : percentText(bar.change, true), bar.change === null ? "text-sm" : cx("text-[1.0625rem]", bar.change >= 0 && "text-[var(--admin-lime)]")],
  ];
  return (
    <div className="mt-[1.375rem] grid gap-5 lg:grid-cols-[minmax(0,646fr)_minmax(0,408fr)]">
      <section aria-label="Revenue by source" className="min-w-0 rounded-lg border border-line bg-surface px-4 pb-1 pt-[0.8125rem] sm:px-[1.4375rem]">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1"><h2 className="text-[1.3125rem] font-bold leading-8 tracking-[-0.01em]">Revenue by source</h2>{controls}</div>
        <p className="mt-2 flex gap-12 text-[0.8125rem] leading-6 text-fg-muted"><span className="flex items-center gap-2"><Swatch color="blue" />Subscriptions</span><span className="flex items-center gap-2"><Swatch color="green" />Platform fees</span></p>
        <div className="mt-7 flex gap-3">
          <div aria-hidden="true" className="admin-mono relative w-10 shrink-0 text-right text-xs leading-4 text-fg-muted sm:ml-[1.5625rem]" style={{ height: `${PLOT}rem` }}>{ticks.map((t) => <span key={t} className="absolute right-0 -translate-y-1/2" style={{ top: `${100 - (t / top) * 100}%` }}>{axisText(t, ticks[1]!)}</span>)}</div>
          <div className="relative h-[13.0625rem] min-w-0 flex-1">
            {ticks.map((t) => <span key={t} aria-hidden="true" className="absolute inset-x-0 h-px bg-line" style={{ top: `${PLOT * (1 - t / top)}rem` }} />)}
            <ul className="absolute inset-0 flex justify-around px-1">
              {bars.map((b, i) => (
                <li key={b.key} className={cx("flex min-w-0 flex-1 justify-center", !crowded && "px-1")}>
                  <button type="button" aria-pressed={i === at} aria-label={`${b.name}: ${centsText(b.total)}. Subscriptions ${centsText(b.subscription)}, platform fees ${centsText(b.fees)}`} onClick={() => setPicked(i)}
                    className={cx("group/bar relative h-full w-full cursor-pointer rounded-sm", crowded ? "max-w-10" : "max-w-[4.75rem]", FOCUS_RING)}>
                    <span className="absolute inset-x-0 top-0 flex flex-col justify-end" style={{ height: `${PLOT}rem` }}>
                      {crowded ? null : <span className="admin-mono flex justify-center whitespace-nowrap pb-1 text-xs leading-5 sm:text-[0.8125rem]">{centsText(b.total)}</span>}
                      {([["fees", SERIES.green], ["subscription", SERIES.blue]] as const).map(([part, color]) => (
                        <span key={part} className={cx("block shrink-0", crowded && "mx-px", i !== at && "group-hover/bar:opacity-85")} style={{ height: `${(Math.max(0, b[part] ?? 0) / top) * 100}%`, backgroundColor: color }} />
                      ))}
                    </span>
                    <span className={cx("admin-mono absolute inset-x-0 bottom-0 flex justify-center whitespace-nowrap text-xs leading-7", i === at ? "text-fg underline underline-offset-4" : "text-fg-muted")}>
                      {!crowded || i % Math.ceil(bars.length / 8) === 0 ? b.label : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>
      <section aria-label="The selected time" aria-live="polite" className="rounded-lg bg-[var(--admin-panel)] px-[1.5625rem] pb-3 pt-[1.1875rem] text-white">
        <p className="admin-mono flex flex-wrap gap-x-8 text-[0.8125rem] uppercase leading-6 text-[var(--admin-lime)]"><span>{bar.name}</span><span aria-hidden="true">/</span><span>Selected</span></p>
        <p className="mt-2.5 text-[2.5625rem] font-bold leading-[3.25rem] tracking-[-0.02em]">{centsText(bar.total)}</p>
        <p className="border-b border-[var(--admin-panel-line)] pb-[1.125rem] text-[0.9375rem] leading-[1.4375rem] text-[var(--admin-panel-muted)]">{bar.note}{bar.missing > 0 ? `. ${bar.missing} not complete` : ""}</p>
        <dl className="mt-[0.8125rem] text-[0.9375rem]">
          {lines.map(([name, value, look]) => <div key={name} className="flex min-h-[2.875rem] items-center justify-between gap-4"><dt>{name}</dt><dd className={cx("admin-mono m-0 text-right", look)}>{value}</dd></div>)}
        </dl>
      </section>
    </div>
  );
}
