"use client";

import { usePathname } from "next/navigation";
import { lazy, Suspense, useEffect, useRef, useState } from "react";

import { Presence } from "@/components/motion/presence";
import { buttonClasses } from "@/components/ui/button";

// Security: clients see the dashboard, so the figures load only once the owner opens this.
const SnapshotFigures = lazy(() => import("@/components/practice-snapshot/snapshot-figures").then((m) => ({ default: m.SnapshotFigures })));

export function SnapshotAction({ studioId }: { studioId: string }) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    panel.current?.focus({ preventScroll: true });
    const close = () => setOpen(false);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      close();
      button.current?.focus();
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) close();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("popstate", close);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("popstate", close);
    };
  }, [open]);

  return (
    <div
      ref={root}
      className="shrink-0"
      onBlur={(e) => {
        if (open && e.relatedTarget && !root.current?.contains(e.relatedTarget as Node)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        data-testid="snapshot-action"
        aria-label="Practice snapshot"
        title="Practice snapshot"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? "snapshot-panel" : undefined}
        onClick={() => setOpen(!open)}
        className={buttonClasses({ variant: "quiet", className: "min-w-11 px-0" })}
      >
        <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4 fill-none stroke-current stroke-[1.5]">
          <path d="M3 13V9m5 4V3m5 10V6" strokeLinecap="round" />
        </svg>
      </button>
      <Presence>
        {open && (
          <div
            ref={panel}
            id="snapshot-panel"
            role="dialog"
            aria-label="Practice snapshot"
            tabIndex={-1}
            data-testid="snapshot-panel"
            data-motion="menu"
            data-motion-from="top-right"
            className="absolute inset-x-0 top-full z-30 mt-1 max-h-[min(36rem,calc(100dvh-12rem))] overflow-y-auto overscroll-contain rounded-lg border border-line-strong bg-surface px-4 py-2 text-fg shadow-lg outline-hidden sm:left-auto sm:w-[26rem]"
          >
            <Suspense fallback={<p role="status" className="min-h-60 py-2 text-sm text-fg-muted">Loading…</p>}>
              <SnapshotFigures studioId={studioId} />
            </Suspense>
          </div>
        )}
      </Presence>
    </div>
  );
}
