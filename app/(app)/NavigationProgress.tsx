"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { NAVIGATION_HELD_EVENT } from "@/lib/navigation/held-event";

// Constraint: presentation only; it never starts or cancels a navigation, and the safety timeout always clears it.

type Phase = "idle" | "loading" | "done";

const SAFETY_MS = 12_000;
// Constraint: LAW 14; BAR_UI_MS equals --hone-duration-ui. The fade ends at 1.5x it, so the reset waits 2x.
export const BAR_UI_MS = 180;
export const BAR_RESET_MS = BAR_UI_MS * 2;
const UI = "var(--hone-duration-ui)";

function isInAppNavigation(event: MouseEvent): boolean {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  const target = event.target;
  if (!(target instanceof Element)) return false;
  const anchor = target.closest("a[href]");
  if (!(anchor instanceof HTMLAnchorElement)) return false;
  if (anchor.target && anchor.target !== "_self") return false;
  if (anchor.hasAttribute("download")) return false;
  if (anchor.getAttribute("aria-disabled") === "true") return false;
  const url = new URL(anchor.href, window.location.href);
  if (url.origin !== window.location.origin) return false;
  if (/\.[a-z0-9]+$/i.test(url.pathname)) return false;
  return url.pathname !== window.location.pathname || url.search !== window.location.search;
}

export function NavigationProgress() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const urlKey = `${pathname}?${searchParams?.toString() ?? ""}`;
  const [phase, setPhase] = useState<Phase>("idle");

  useEffect(() => {
    const held = new WeakSet<Event>();
    let pending: ReturnType<typeof setTimeout> | undefined;
    const onClick = (event: MouseEvent) => {
      if (!isInAppNavigation(event)) return;
      clearTimeout(pending);
      const startedAt = window.location.href;
      // Constraint: decide after every click listener ran, so a guard's hold wins in either order.
      pending = setTimeout(() => {
        if (held.has(event) || window.location.href !== startedAt) return;
        setPhase("loading");
      }, 0);
    };
    const onHeld = (event: Event) => {
      const click = (event as CustomEvent<Event | undefined>).detail;
      if (click) held.add(click);
      setPhase("idle");
    };
    document.addEventListener("click", onClick, true);
    window.addEventListener(NAVIGATION_HELD_EVENT, onHeld);
    return () => {
      clearTimeout(pending);
      document.removeEventListener("click", onClick, true);
      window.removeEventListener(NAVIGATION_HELD_EVENT, onHeld);
    };
  }, []);

  useEffect(() => {
    setPhase((current) => (current === "loading" ? "done" : current));
  }, [urlKey]);

  useEffect(() => {
    if (phase === "idle") return;
    const timer = setTimeout(() => setPhase("idle"), phase === "done" ? BAR_RESET_MS : SAFETY_MS);
    return () => clearTimeout(timer);
  }, [phase]);

  return (
    <div
      aria-hidden="true"
      data-testid="navigation-progress"
      data-phase={phase}
      className="pointer-events-none fixed inset-x-0 top-0 z-50 h-0.5 print:hidden"
    >
      <div
        className="h-full w-full origin-left bg-[var(--color-accent)] dark:bg-neutral-100 motion-reduce:transition-none!"
        style={{
          transform: `scaleX(${phase === "idle" ? 0.12 : phase === "loading" ? 0.85 : 1})`,
          opacity: phase === "loading" ? 1 : 0,
          transition:
            phase === "loading"
              ? "transform 8s cubic-bezier(0.1, 0.7, 0.2, 1), opacity 0ms"
              : phase === "done"
                ? `transform ${UI} ease-out, opacity ${UI} ease-out calc(${UI} / 2)`
                : "none",
        }}
      />
    </div>
  );
}
