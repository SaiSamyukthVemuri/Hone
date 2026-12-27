"use client";

import { useEffect, useState } from "react";

export const GETTING_STARTED_STATUS_PATH = "/api/getting-started/status";

async function readComplete(signal: AbortSignal): Promise<boolean> {
  const response = await fetch(GETTING_STARTED_STATUS_PATH, {
    method: "GET",
    cache: "no-store",
    credentials: "same-origin",
    signal,
  });
  if (response.status !== 200) return false;
  const body: unknown = await response.json();
  return typeof body === "object" && body !== null && (body as { complete?: unknown }).complete === true;
}

export function useGettingStartedCompleteOnOpen(open: boolean, enabled: boolean): boolean | null {
  const [openCount, setOpenCount] = useState(0);
  const [wasOpen, setWasOpen] = useState(false);
  const [answer, setAnswer] = useState<{ openCount: number; complete: boolean } | null>(null);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setOpenCount(openCount + 1);
  }
  useEffect(() => {
    if (!open || !enabled) return;
    const controller = new AbortController();
    const settle = (complete: boolean) => {
      if (!controller.signal.aborted) setAnswer({ openCount, complete });
    };
    readComplete(controller.signal).then(settle, () => settle(false));
    return () => controller.abort();
  }, [open, enabled, openCount]);
  if (!open || !enabled) return false;
  return answer?.openCount === openCount ? answer.complete : null;
}
