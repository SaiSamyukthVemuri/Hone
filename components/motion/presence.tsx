"use client";

import { createContext, useContext, useInsertionEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useMountedByClient } from "./mounted-by-client";

// Constraint: --hone-duration-ui (180ms) plus one frame, so the last painted step is never cut off.
export const PRESENCE_EXIT_MS = 200;

type Phase = "static" | "open" | "closing" | "closed";

const ClosingContext = createContext(false);

export function usePresenceClosing(): boolean {
  return useContext(ClosingContext);
}

function motionIsOff(): boolean {
  return typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function Presence({
  children,
  open = children !== null && children !== undefined && typeof children !== "boolean",
  returnFocus = true,
}: {
  children: ReactNode;
  open?: boolean;
  returnFocus?: boolean;
}) {
  const mountedByClient = useMountedByClient();
  const [phase, setPhase] = useState<Phase>(!open ? "closed" : mountedByClient ? "open" : "static");
  const [opening, setOpening] = useState(0);
  const layer = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  const lastShown = useRef<ReactNode>(null);
  const outerClosing = useContext(ClosingContext);

  const shown = phase === "static" || phase === "open";
  if (open && !shown) {
    setPhase("open");
    setOpening(opening + 1);
  }
  if (!open && shown) setPhase("closing");

  // Constraint: insertion effects run before the new layer can take focus, so this still sees the opener.
  useInsertionEffect(() => {
    if (open) opener.current = document.activeElement;
  }, [open]);

  useLayoutEffect(() => {
    if (open) lastShown.current = children;
  });

  useLayoutEffect(() => {
    if (phase !== "closing") return;
    const box = layer.current;
    for (const modal of box?.querySelectorAll("[aria-modal]") ?? []) modal.removeAttribute("aria-modal");
    const focused = document.activeElement;
    const inside = focused instanceof HTMLElement && box?.contains(focused);
    if (inside) focused.blur();
    const lost = inside || focused === null || focused === document.body;
    if (returnFocus && lost && opener.current instanceof HTMLElement) opener.current.focus();
    if (motionIsOff()) {
      setPhase("closed");
      return;
    }
    const timer = window.setTimeout(() => {
      const now = document.activeElement;
      flushSync(() => setPhase("closed"));
      // Constraint: a dialog that hands focus back when it unmounts must not take it from where the person is by now.
      if (now instanceof HTMLElement && now !== document.activeElement) now.focus({ preventScroll: true });
    }, PRESENCE_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [phase, returnFocus]);

  if (phase === "closed") return null;
  const closing = phase === "closing";
  return (
    <ClosingContext.Provider value={closing || outerClosing}>
      <div
        key={opening}
        ref={layer}
        data-presence={phase}
        inert={closing}
        aria-hidden={closing || undefined}
        className="contents"
      >
        {closing ? lastShown.current : children}
      </div>
    </ClosingContext.Provider>
  );
}
