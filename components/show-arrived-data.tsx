"use client";

import { useEffect, useState } from "react";

const AFTER_MS = [50, 500, 2_000];
const isAppFetch = (entry: PerformanceEntry) =>
  (entry as PerformanceResourceTiming).initiatorType === "fetch"
  && entry.name.startsWith(`${window.location.origin}/`)
  && !entry.name.startsWith(`${window.location.origin}/monitoring`);

// Constraint: React can hold back arrived data until something changes, so this changes something.
export function ShowArrivedData() {
  const [, change] = useState(0);
  useEffect(() => {
    if (typeof PerformanceObserver === "undefined" || !PerformanceObserver.supportedEntryTypes?.includes("resource")) return;
    let timers: number[] = [];
    const arrivals = new PerformanceObserver((list) => {
      if (!list.getEntries().some(isAppFetch)) return;
      timers.forEach((timer) => window.clearTimeout(timer));
      timers = AFTER_MS.map((ms) => window.setTimeout(() => change((count) => count + 1), ms));
    });
    arrivals.observe({ type: "resource" });
    return () => {
      arrivals.disconnect();
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, []);
  return null;
}
