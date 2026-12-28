"use client";

import { useState, type PointerEvent } from "react";

type Period = { label: string; current: string; previous?: string };

export function PeriodInspector({ periods, title, left, right, top, bottom }: {
  periods: readonly Period[];
  title: string;
  left: string;
  right: string;
  top: string;
  bottom: string;
}) {
  const [selection, select] = useState<number | null>(null);
  if (!periods.length) return null;
  const last = periods.length - 1;
  const index = Math.min(selection ?? last, last);
  const period = periods[index];
  const percent = last ? index * 100 / last : 50;
  const comparison = period.previous ? `, previous ${period.previous}` : "";

  function inspect(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    select(Math.max(0, Math.min(last, Math.round((event.clientX - rect.left) / rect.width * last))));
  }

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={title}
      aria-valuemin={1}
      aria-valuemax={periods.length}
      aria-valuenow={index + 1}
      aria-valuetext={`${period.label}, ${period.current}${comparison}`}
      className="absolute cursor-crosshair touch-pan-y focus-visible:outline-2 print:hidden"
      style={{ left, right, top, bottom }}
      onPointerDown={inspect}
      onPointerMove={inspect}
      onPointerLeave={event => { if (event.pointerType === "mouse" && !event.currentTarget.matches(":focus-visible")) select(null); }}
      onPointerCancel={() => select(null)}
      onFocus={() => select(value => value ?? last)}
      onBlur={() => select(null)}
      onKeyDown={event => {
        switch (event.key) {
          case "ArrowLeft": case "ArrowDown": select(Math.max(0, index - 1)); break;
          case "ArrowRight": case "ArrowUp": select(Math.min(last, index + 1)); break;
          case "Home": select(0); break;
          case "End": select(last); break;
          case "Escape": select(null); break;
          default: return;
        }
        event.preventDefault();
      }}
    >
      {selection !== null && (
        <>
          <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 w-px bg-fg" style={{ left: percent + "%" }} />
          <span aria-hidden="true" className="pointer-events-none absolute top-0 grid rounded bg-fg px-2 py-1 text-xs text-surface tabular-nums"
            style={percent < 50 ? { right: 0 } : { left: 0 }}>
            <span>{period.label}</span>
            <strong>{period.current}</strong>
            {period.previous && <span>Previous {period.previous}</span>}
          </span>
        </>
      )}
    </div>
  );
}
