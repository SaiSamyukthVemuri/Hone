"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

const TICK_MS = 1_000;
const REFRESH_EVERY_MS = 4_000;
const GIVE_UP_MS = 30_000;

export function usePageRefreshAfterAction(serverSnapshot: unknown, pending: boolean) {
  const router = useRouter();
  const [requestedAt, setRequestedAt] = useState<{ snapshot: unknown } | null>(null);
  const [stale, setStale] = useState(false);
  const [, retryRender] = useState(0);
  const waiting = requestedAt !== null && requestedAt.snapshot === serverSnapshot;

  // Constraint: bundled React can drop a suspended transition wake-up (react#35399); updates retry it
  useEffect(() => {
    if (!waiting || pending) return;
    router.refresh();
    let elapsed = 0;
    const timer = setInterval(() => {
      elapsed += TICK_MS;
      retryRender((n) => n + 1);
      if (elapsed >= GIVE_UP_MS) {
        clearInterval(timer);
        setStale(true);
      } else if (elapsed % REFRESH_EVERY_MS === 0) {
        router.refresh();
      }
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [waiting, pending, router]);

  return {
    requestPageRefresh: () => {
      setStale(false);
      setRequestedAt({ snapshot: serverSnapshot });
    },
    cancelPageRefresh: () => {
      setStale(false);
      setRequestedAt(null);
    },
    pageUpdateStale: stale && waiting,
  };
}
