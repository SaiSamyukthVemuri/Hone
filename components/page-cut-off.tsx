"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

const WAIT_MS = 20_000;
const LINE = "border-t border-line-strong bg-surface text-fg print:hidden";
const ROW = "mx-auto flex max-w-[86rem] flex-wrap items-center gap-x-3 px-4 py-2 text-sm md:px-8";
const ACTION = "inline-flex min-h-11 items-center font-medium underline underline-offset-2";
const subscribeToNothing = () => () => {};

// Constraint: when the connection breaks, the browser fires no event and keeps readyState at "loading".
export function PageCutOff() {
  const pathname = usePathname();
  const opened = useRef(pathname);
  const left = useRef(false);
  const running = useSyncExternalStore(subscribeToNothing, () => true, () => false);
  const [cutOff, setCutOff] = useState(false);
  useEffect(() => {
    // Constraint: a page opened later inside the app arrives whole while readyState stays "loading".
    if (pathname !== opened.current) { left.current = true; setCutOff(false); }
    if (left.current || document.readyState !== "loading") return;
    const timer = window.setTimeout(() => setCutOff(true), WAIT_MS);
    const arrived = () => { window.clearTimeout(timer); setCutOff(false); };
    document.addEventListener("DOMContentLoaded", arrived);
    return () => { window.clearTimeout(timer); document.removeEventListener("DOMContentLoaded", arrived); };
  }, [pathname]);
  // Constraint: a page cut off before React's data never runs a script, so CSS alone shows this one.
  if (!running) {
    return (
      <aside role="status" className={`hone-late-line fixed inset-x-0 bottom-0 z-20 ${LINE}`}>
        <div className={ROW}>
          <p>This page is taking longer than usual. Reload it to try again.</p>
          <a href="" className={ACTION}>Reload page</a>
        </div>
      </aside>
    );
  }
  if (!cutOff || pathname !== opened.current) return null;
  return (
    <aside role="status" className={`sticky bottom-0 z-20 ${LINE}`}>
      <div className={ROW}>
        <p>Part of this page hasn&apos;t arrived. Reload it to see everything.</p>
        <button type="button" onClick={() => window.location.reload()} className={ACTION}>
          Reload page
        </button>
      </div>
    </aside>
  );
}
