"use client";

import { useEffect, useState } from "react";
import { gettingStartedCompleteAction } from "./getting-started-status-action";

export function useGettingStartedCompleteOnOpen(open: boolean, enabled: boolean): boolean {
  const [complete, setComplete] = useState(false);
  useEffect(() => {
    if (!open || !enabled) return;
    let cancelled = false;
    gettingStartedCompleteAction().then(
      (value) => {
        if (!cancelled) setComplete(value === true);
      },
      () => {
        if (!cancelled) setComplete(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [open, enabled]);
  return complete;
}
