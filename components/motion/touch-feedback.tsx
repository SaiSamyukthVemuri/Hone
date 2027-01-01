"use client";

import { useEffect } from "react";

// Constraint: Touch can defer :active until release. Keep activation and scroll cancellation native.
export function TouchFeedback() {
  useEffect(() => {
    let held: { id: number; control: Element } | null = null;
    const clear = () => {
      held?.control.removeAttribute("data-touch-press");
      held = null;
    };
    const down = (event: PointerEvent) => {
      if (event.pointerType !== "touch" && event.pointerType !== "pen") return;
      clear();
      if (!event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
      const control = event.target.closest(
        'a[href], button, summary, [role="button"], [role="tab"], [role="switch"], input[type="submit"], label',
      );
      if (!control || control.closest('.marketing-surface, [inert], [aria-disabled="true"], [draggable="true"], .touch-none')) return;
      const field = control instanceof HTMLLabelElement ? control.control : control;
      if (!field || field.matches(':disabled, [aria-disabled="true"], [aria-busy="true"]')) return;
      if (field !== control && !control.classList.contains("hone-press-target") &&
          !field.matches('input[type="radio"], input[type="checkbox"]')) return;
      held = { id: event.pointerId, control };
      control.setAttribute("data-touch-press", "");
    };
    const end = (event: PointerEvent) => {
      if (held?.id === event.pointerId) clear();
    };
    const controller = new AbortController();
    const options = { capture: true, passive: true, signal: controller.signal };
    document.addEventListener("pointerdown", down, options);
    document.addEventListener("pointerup", end, options);
    document.addEventListener("pointercancel", end, options);
    document.addEventListener("lostpointercapture", end, options);
    window.addEventListener("blur", clear, { signal: controller.signal });
    window.addEventListener("pagehide", clear, options);
    return () => {
      controller.abort();
      clear();
    };
  }, []);

  return null;
}
