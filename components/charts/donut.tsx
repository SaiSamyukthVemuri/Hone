"use client";

import { useState, type PointerEvent } from "react";

import { cx } from "@/components/ui/control-base";
import { DataDot } from "@/components/ui/data-dot";
import { DATA_COLOR, DATA_EASE, type DataTone } from "@/components/ui/data-tone";
import { FOCUS_RING } from "@/components/ui/control-base";
import { OPENS_ROW } from "@/components/ui/opens";
import { PendingContainerLink } from "@/components/pending-link";
import { ringPartAt, segmentShares } from "@/lib/business-analytics/chart-geometry";

import { chartFormatter, type ChartFormat } from "./chart-format";

export type DonutPart = { key: string; label: string; value: number; tone: DataTone; href?: string };

const VIEW = 120;
const RADIUS = 48;

export function Donut({
  parts,
  total,
  format,
  onPick,
  centerLabel,
}: {
  parts: readonly DonutPart[];
  total: number;
  format: ChartFormat;
  onPick?: (key: string) => void;
  centerLabel: string;
}) {
  const [active, setActive] = useState<string | null>(null);
  const text = chartFormatter(format);
  const shares = segmentShares(parts.filter((p) => p.value > 0));
  const shown = active === null ? undefined : parts.find((p) => p.key === active);
  const shownShare = shares.find((s) => s.key === active)?.fraction;
  let offset = 0;

  function partUnder(event: PointerEvent<SVGSVGElement>): string | null {
    const box = event.currentTarget.getBoundingClientRect();
    if (!box.width) return null;
    const x = ((event.clientX - box.left) / box.width) * VIEW - VIEW / 2;
    const y = ((event.clientY - box.top) / box.height) * VIEW - VIEW / 2;
    const distance = Math.hypot(x, y);
    return Math.abs(distance - RADIUS) > 10 ? null : ringPartAt(shares, x, y);
  }

  return (
    <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
      <div className="relative h-36 w-36 shrink-0">
        <svg
          viewBox={`0 0 ${VIEW} ${VIEW}`}
          className="h-full w-full"
          role="img"
          aria-label={`${centerLabel}: ${parts.map((p) => `${p.label} ${text(p.value)}`).join(", ")}`}
          onPointerMove={(e) => setActive(partUnder(e))}
          onPointerDown={(e) => setActive(partUnder(e))}
          onPointerLeave={(e) => { if (e.pointerType === "mouse") setActive(null); }}
        >
          {shares.length === 0 ? <circle cx={60} cy={60} r={RADIUS} fill="none" stroke={DATA_COLOR.neutral} strokeWidth={12} opacity={0.3} /> : shares.map((s) => {
            const pct = s.fraction * 100;
            const at = offset;
            offset += pct;
            return (
              <circle
                key={s.key}
                cx={60}
                cy={60}
                r={RADIUS}
                fill="none"
                stroke={DATA_COLOR[parts.find((p) => p.key === s.key)!.tone]}
                strokeWidth={active === s.key ? 16 : 12}
                opacity={shownShare === undefined || active === s.key ? 1 : 0.25}
                pathLength={100}
                strokeDasharray={`${Math.max(0, pct - 0.5)} 100`}
                strokeDashoffset={-at}
                transform="rotate(-90 60 60)"
                className={DATA_EASE}
              />
            );
          })}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-[10px] text-fg-muted">{!shown ? centerLabel : shownShare === undefined ? "Net refund" : `${(shownShare * 100).toFixed(1)}%`}</span>
          <b className="text-sm tabular-nums">{text(shown?.value ?? total)}</b>
        </div>
      </div>
      <ul className="flex w-full min-w-0 flex-col">
        {parts.map((p) => {
          const row = {
            onMouseEnter: () => setActive(p.key),
            onMouseLeave: () => setActive(null),
            onFocus: () => setActive(p.key),
            onBlur: () => setActive(null),
            className: cx("flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm pointer-coarse:min-h-11", OPENS_ROW, FOCUS_RING, active === p.key && "bg-surface-sunken"),
          };
          const label = (
            <>
              <span className="flex min-w-0 items-center gap-2"><DataDot tone={p.tone} className="h-2.5 w-2.5" /><span className="min-w-0">{p.label}</span></span>
              <span className="tabular-nums">{text(p.value)}</span>
            </>
          );
          return (
            <li key={p.key}>
              {p.href !== undefined ? <PendingContainerLink href={p.href} {...row}>{label}</PendingContainerLink> : <button type="button" onClick={() => { setActive(p.key); onPick?.(p.key); }} {...row}>{label}</button>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
