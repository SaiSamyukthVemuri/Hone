"use client";

import { useId, useRef, useState, type PointerEvent, type ReactNode } from "react";

type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };
const clamp = (n: number, max = 1) => Math.max(0, Math.min(max, n));

function position(event: PointerEvent<HTMLDivElement>): Point {
  const r = event.currentTarget.getBoundingClientRect();
  return { x: clamp((event.clientX - r.left) / r.width), y: clamp((event.clientY - r.top) / r.height) };
}

function region(a: Point, b: Point): Box {
  if (Math.abs(a.x - b.x) < .01 || Math.abs(a.y - b.y) < .01) {
    return { x: clamp(a.x - .06, .88), y: clamp(a.y - .06, .88), width: .12, height: .12 };
  }
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

export function PhotoMarks({ children }: { children?: ReactNode }) {
  const [active, setActive] = useState(false);
  const [marks, setMarks] = useState<Box[]>([]);
  const [preview, setPreview] = useState<Box | null>(null);
  const drag = useRef<{ id: number; start: Point } | null>(null);
  const hint = useId();
  function cancel() {
    drag.current = null;
    setPreview(null);
  }
  return (
    <div className="flex min-w-0 flex-col items-center gap-2">
      <div className="relative max-w-full">
        {children}
        {active && (
          <div
            className="absolute inset-0 touch-none cursor-crosshair select-none focus-visible:outline-2"
            role="group" tabIndex={0} aria-label="Treatment area marks" aria-describedby={hint}
            onPointerDown={e => {
              if (!e.isPrimary || e.button !== 0 || drag.current) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              const start = position(e);
              drag.current = { id: e.pointerId, start };
              setPreview(region(start, start));
            }}
            onPointerMove={e => {
              if (drag.current?.id === e.pointerId) setPreview(region(drag.current.start, position(e)));
            }}
            onPointerUp={e => {
              if (drag.current?.id !== e.pointerId) return;
              const box = region(drag.current.start, position(e));
              setMarks(list => [...list, box]);
              cancel();
            }}
            onLostPointerCapture={e => { if (drag.current?.id === e.pointerId) cancel(); }}
            onPointerCancel={e => { if (drag.current?.id === e.pointerId) cancel(); }}
            onKeyDown={e => {
              if (e.altKey || e.metaKey || e.ctrlKey || drag.current) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                if (!e.repeat) setMarks([...marks, { x: .44, y: .44, width: .12, height: .12 }]);
                return;
              }
              const last = marks.at(-1);
              if (!last) return;
              const dx = e.key === "ArrowLeft" ? -.02 : e.key === "ArrowRight" ? .02 : 0;
              const dy = e.key === "ArrowUp" ? -.02 : e.key === "ArrowDown" ? .02 : 0;
              if (!dx && !dy) return;
              e.preventDefault();
              const next = e.shiftKey
                ? { ...last, width: clamp(Math.max(.01, last.width + dx), 1 - last.x), height: clamp(Math.max(.01, last.height + dy), 1 - last.y) }
                : { ...last, x: clamp(last.x + dx, 1 - last.width), y: clamp(last.y + dy, 1 - last.height) };
              setMarks([...marks.slice(0, -1), next]);
            }}
          >
            <svg aria-hidden="true" viewBox="0 0 1 1" preserveAspectRatio="none" fill="none"
              className="pointer-events-none absolute inset-0 size-full">
              {(preview ? [...marks, preview] : marks).map((box, index) => (
                <g key={index}>
                  <rect {...box} stroke="black" strokeWidth="4" vectorEffect="non-scaling-stroke" />
                  <rect {...box} stroke="white" strokeWidth="2" vectorEffect="non-scaling-stroke" />
                </g>
              ))}
            </svg>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-x-4 text-sm">
        <button type="button" className="min-h-11 underline underline-offset-4"
          onClick={() => { cancel(); setMarks([]); setActive(!active); }}>
          {active ? "Discard marks" : "Mark treatment areas"}
        </button>
        {active && <span>Marks disappear when you close the preview.</span>}
        {active && <button type="button" disabled={!marks.length} className="min-h-11 underline disabled:opacity-50"
          onClick={() => setMarks(list => list.slice(0, -1))}>Undo mark</button>}
      </div>
      {active && <span className="sr-only" role="status">{marks.length} {marks.length === 1 ? "mark" : "marks"}</span>}
      <span id={hint} className="sr-only">Press Enter to add a mark. Use arrows to move it or Shift and arrows to resize it.</span>
    </div>
  );
}
