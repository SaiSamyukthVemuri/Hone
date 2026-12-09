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

export function useGettingStartedCompleteOnOpen(open: boolean, enabled: boolean): boolean {
  const [complete, setComplete] = useState(false);
  useEffect(() => {
    if (!open || !enabled) return;
    const controller = new AbortController();
    readComplete(controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setComplete(value);
      },
      () => {
        if (!controller.signal.aborted) setComplete(false);
      },
    );
    return () => controller.abort();
  }, [open, enabled]);
  return complete;
}
