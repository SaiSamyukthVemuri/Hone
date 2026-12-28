"use client";

import { useEffect, type RefObject } from "react";

export function useLeftDrawerSwipe(ref: RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  useEffect(() => {
    const drawer = ref.current;
    if (!open || !drawer) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let start: { id: number; x: number; y: number } | null = null;

    const reset = () => {
      if (!start) return;
      start = null;
      drawer.style.removeProperty("--drawer-pull");
    };
    const down = (event: PointerEvent) => {
      if (event.pointerType !== "touch") return;
      if (!event.isPrimary) return reset();
      if (!(event.target instanceof Element) ||
          event.target.closest("a,button,label,input,select,textarea,summary,[role=button],[contenteditable]")) return;
      start = { id: event.pointerId, x: event.clientX, y: event.clientY };
    };
    const move = (event: PointerEvent) => {
      if (event.pointerId !== start?.id) return;
      const dx = start.x - event.clientX;
      const dy = Math.abs(start.y - event.clientY);
      if (Math.max(Math.abs(dx), dy) < 8 && !drawer.style.getPropertyValue("--drawer-pull")) return;
      if (dy > Math.abs(dx)) return reset();
      if (!reduced.matches) drawer.style.setProperty("--drawer-pull", `translateX(${Math.min(-dx, 0)}px)`);
    };
    const finish = (event: PointerEvent) => {
      if (event.pointerId !== start?.id) return;
      const dx = start.x - event.clientX;
      const dy = Math.abs(start.y - event.clientY);
      reset();
      if (event.type === "pointerup" && dx >= 72 && dx > dy) close();
    };

    drawer.addEventListener("pointerdown", down);
    drawer.addEventListener("pointermove", move);
    drawer.addEventListener("pointerup", finish);
    drawer.addEventListener("pointercancel", finish);
    drawer.addEventListener("lostpointercapture", finish);
    window.addEventListener("blur", reset);
    return () => {
      drawer.removeEventListener("pointerdown", down);
      drawer.removeEventListener("pointermove", move);
      drawer.removeEventListener("pointerup", finish);
      drawer.removeEventListener("pointercancel", finish);
      drawer.removeEventListener("lostpointercapture", finish);
      window.removeEventListener("blur", reset);
      reset();
    };
  }, [ref, open, close]);
}
