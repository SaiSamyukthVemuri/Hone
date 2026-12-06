"use client";

// Shared slot selection for calendar time grids (components/calendar/time-grid): press, drag a range, release.
//
// One model, two calendars. The owner/practitioner Calendar (DayColumn) uses it
// MOUSE-ONLY (PR #228: on touch devices a scroll-flick must never become a
// booking). The receptionist desk grid opts in to TOUCH as well, as a long press
// and then a drag, driven by plain touch events (not pointer events): on iOS
// Safari a pointer stream over a scrollable grid is cancelled as soon as the
// browser decides the finger is scrolling, and a long press on a button raises
// the callout. With touch events the page keeps its native vertical scroll until
// the hold completes, and only then does the grid take the gesture (a
// non-passive touchmove listener that prevents scrolling for that drag only).
//
// Geometry is the caller's: `localY` maps a viewport Y to grid pixels, and the
// caller turns a tap Y or a (start, end) Y pair into its own booking draft.

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

/** Pixel distance below which a press and release is a tap, not a drag (an accidental 1-2 px wiggle stays a tap). */
export const SLOT_DRAG_THRESHOLD_PX = 3;
/** How long a finger rests before a touch drag starts, and how far it may move first before the press reads as a scroll instead. */
export const SLOT_TOUCH_HOLD_MS = 450;
export const SLOT_TOUCH_SLOP_PX = 10;
/** How long the click a browser sends after a handled press is ignored (it can land on another element, so the flag must not linger). */
const CLICK_SUPPRESS_MS = 400;

export type SlotDrag = { startY: number; currentY: number };

type Options = {
  /** Viewport clientY to grid-local pixels. */
  localY: (clientY: number) => number;
  /** A press and release without a drag (mouse), or a held finger lifted without moving. */
  onTap: (y: number) => void;
  /** A dragged range, in grid-local pixels, in the order it was drawn. */
  onRange: (startY: number, endY: number) => void;
  /** Whether a press on this target may begin a selection (default: any press on the element carrying the handlers). */
  canStart?: (target: EventTarget | null) => boolean;
  /** Opt in to touch long-press-then-drag (the desk). Absent: touch input is ignored, as on the owner Calendar (PR #228). */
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
    // The press is handled here, so the click the browser sends after it must not act again.
    if (suppressClick.current) clearTimeout(suppressClick.current);
    suppressClick.current = setTimeout(() => { suppressClick.current = null; }, CLICK_SUPPRESS_MS);
    if (Math.abs(endY - startY) < SLOT_DRAG_THRESHOLD_PX) latest.current.onTap(startY);
    else latest.current.onRange(startY, endY);
  }

  // Mouse: left button only. Touch and pen pointers are ignored here (touch has its own path below, and only when opted in).
  const pointerHandlers = {
    onPointerDown(e: ReactPointerEvent<HTMLElement>) {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      if (latest.current.canStart && !latest.current.canStart(e.target)) return;
      const y = latest.current.localY(e.clientY);
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* some test environments throw; the drag still works without capture */ }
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
      try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* capture was never set */ }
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

  // Touch (opt-in): a long press, then a drag. Native listeners, because React's touch listeners are passive and could not stop the scroll.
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
      // A finger that moves before the hold completes is scrolling: let the page have it.
      if (hold && Math.hypot(t.clientX - hold.x, t.clientY - hold.y) > SLOT_TOUCH_SLOP_PX) cancelHold();
      if (!dragging) return;
      if (event.cancelable) event.preventDefault();
      setDrag({ startY: dragging.startY, currentY: latest.current.localY(t.clientY) });
    };
    const onEnd = (event: TouchEvent) => {
      if (hold) { cancelHold(); return; } // a quick lift: the target's own click handles the tap
      if (!dragging) return;
      const { startY } = dragging;
      dragging = null;
      setDrag(null);
      // Cancels the compatibility mouse events and click that would follow; the suppression below covers browsers that send them anyway.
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
    /** Ref for the element whose touches may start a selection (only used with `touch`). */
    touchRef: setTouchElement,
    /** Drops a selection in flight (e.g. the column moved to another date). */
    cancel,
    /** True once, right after a press this hook handled: the browser's following click must not act again. */
    consumeClick(): boolean {
      if (!suppressClick.current) return false;
      clearTimeout(suppressClick.current);
      suppressClick.current = null;
      return true;
    },
  };
}

/** The live selection band: sits above the empty grid but below appointment cards, and never takes a pointer. */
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
