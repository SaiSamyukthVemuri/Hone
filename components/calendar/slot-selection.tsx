"use client";


import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

export const SLOT_DRAG_THRESHOLD_PX = 3;
export const SLOT_TOUCH_HOLD_MS = 450;
export const SLOT_TOUCH_SLOP_PX = 10;
const CLICK_SUPPRESS_MS = 400;

export type SlotDrag = { startY: number; currentY: number };

type Options = {
  localY: (clientY: number) => number;
  onTap: (y: number) => void;
  onRange: (startY: number, endY: number) => void;
  canStart?: (target: EventTarget | null) => boolean;
  touch?: boolean;
};

export function useSlotSelection(options: Options) {
  const [drag, setDrag] = useState<SlotDrag | null>(null);
  const latest = useRef(options);
  useEffect(() => { latest.current = options; });
  const pointer = useRef<{ id: number; startY: number } | null>(null);
  const suppressClick = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [touchElement, setTouchElement] = useState<HTMLElement | null>(null);
  const touchEnabled = options.touch === true;

  const cancel = useCallback(() => { pointer.current = null; setDrag(null); }, []);

  function finish(startY: number, endY: number) {
    if (suppressClick.current) clearTimeout(suppressClick.current);
    suppressClick.current = setTimeout(() => { suppressClick.current = null; }, CLICK_SUPPRESS_MS);
    if (Math.abs(endY - startY) < SLOT_DRAG_THRESHOLD_PX) latest.current.onTap(startY);
    else latest.current.onRange(startY, endY);
  }

  const pointerHandlers = {
    onPointerDown(e: ReactPointerEvent<HTMLElement>) {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      if (latest.current.canStart && !latest.current.canStart(e.target)) return;
      const y = latest.current.localY(e.clientY);
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
      pointer.current = { id: e.pointerId, startY: y };
      setDrag({ startY: y, currentY: y });
    },
    onPointerMove(e: ReactPointerEvent<HTMLElement>) {
      const p = pointer.current;
      if (!p || p.id !== e.pointerId) return;
      setDrag({ startY: p.startY, currentY: latest.current.localY(e.clientY) });
    },
    onPointerUp(e: ReactPointerEvent<HTMLElement>) {
      const p = pointer.current;
      if (!p || p.id !== e.pointerId) return;
      const endY = latest.current.localY(e.clientY);
      try { e.currentTarget.releasePointerCapture(e.pointerId); } catch {}
      pointer.current = null;
      setDrag(null);
      finish(p.startY, endY);
    },
    onPointerCancel(e: ReactPointerEvent<HTMLElement>) {
      if (pointer.current?.id !== e.pointerId) return;
      pointer.current = null;
      setDrag(null);
    },
  };

  useEffect(() => {
    const element = touchElement;
    if (!element || !touchEnabled) return;
    let hold: { x: number; y: number; startY: number; timer: ReturnType<typeof setTimeout> } | null = null;
    let dragging: { startY: number } | null = null;
    const cancelHold = () => { if (hold) clearTimeout(hold.timer); hold = null; };
    const reset = () => { cancelHold(); if (dragging) { dragging = null; setDrag(null); } };
    const onStart = (event: TouchEvent) => {
      reset();
      if (event.touches.length !== 1) return;
      if (latest.current.canStart && !latest.current.canStart(event.target)) return;
      const t = event.touches[0];
      const startY = latest.current.localY(t.clientY);
      hold = { x: t.clientX, y: t.clientY, startY, timer: setTimeout(() => {
        hold = null;
        dragging = { startY };
        setDrag({ startY, currentY: startY });
      }, SLOT_TOUCH_HOLD_MS) };
    };
    const onMove = (event: TouchEvent) => {
      const t = event.touches[0];
      if (!t) return;
      if (hold && Math.hypot(t.clientX - hold.x, t.clientY - hold.y) > SLOT_TOUCH_SLOP_PX) cancelHold();
      if (!dragging) return;
      if (event.cancelable) event.preventDefault();
      setDrag({ startY: dragging.startY, currentY: latest.current.localY(t.clientY) });
    };
    const onEnd = (event: TouchEvent) => {
      if (hold) { cancelHold(); return; }
      if (!dragging) return;
      const { startY } = dragging;
      dragging = null;
      setDrag(null);
      if (event.cancelable) event.preventDefault();
      const t = event.changedTouches[0];
      finish(startY, t ? latest.current.localY(t.clientY) : startY);
    };
    const onContextMenu = (event: Event) => { if (hold || dragging) event.preventDefault(); };
    element.addEventListener("touchstart", onStart, { passive: true });
    element.addEventListener("touchmove", onMove, { passive: false });
    element.addEventListener("touchend", onEnd, { passive: false });
    element.addEventListener("touchcancel", reset);
    element.addEventListener("contextmenu", onContextMenu);
    return () => {
      reset();
      element.removeEventListener("touchstart", onStart);
      element.removeEventListener("touchmove", onMove);
      element.removeEventListener("touchend", onEnd);
      element.removeEventListener("touchcancel", reset);
      element.removeEventListener("contextmenu", onContextMenu);
    };
  }, [touchElement, touchEnabled]);

  useEffect(() => () => { if (suppressClick.current) clearTimeout(suppressClick.current); }, []);

  return {
    drag,
    pointerHandlers,
    touchRef: setTouchElement,
    cancel,
    consumeClick(): boolean {
      if (!suppressClick.current) return false;
      clearTimeout(suppressClick.current);
      suppressClick.current = null;
      return true;
    },
  };
}

export function SlotSelectionOverlay({ style, children }: { style: { top: number; height: number }; children?: ReactNode }) {
  return <div
    aria-hidden
    data-slot-selection
    style={style}
    className="pointer-events-none absolute inset-x-1 z-[6] flex items-start rounded-md border border-sky-400/70 bg-sky-200/40 px-2 py-1 text-[11px] font-medium text-sky-900 shadow-sm dark:border-sky-500/70 dark:bg-sky-500/20 dark:text-sky-100"
  >
    {children}
  </div>;
}
