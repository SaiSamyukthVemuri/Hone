"use client";

import { useCallback, useRef, type ReactNode } from "react";
import { useStarted } from "@/lib/forms/early-answers";

// Security: A consent, a health tick or a signature counts only from a tap or key the running page saw.
export function OnlyOnceStarted({ children }: { children: ReactNode }) {
  const started = useStarted();
  const redrawn = useRef(false);
  const asTheFormHoldsIt = useCallback((group: HTMLDivElement | null) => {
    if (!group || redrawn.current) return;
    redrawn.current = true;
    group.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea").forEach((box) => {
      if (box instanceof HTMLInputElement && (box.type === "checkbox" || box.type === "radio")) box.checked = box.defaultChecked;
      else box.value = box.defaultValue;
    });
  }, []);
  return (
    <div ref={asTheFormHoldsIt} className="contents" inert={!started}>
      {children}
    </div>
  );
}
