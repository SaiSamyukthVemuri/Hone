"use client";

import { useEffect, useState } from "react";

import { startsInText } from "@/lib/dashboard/starts-in";

export function StartsIn({ startsAt, now }: { startsAt: string; now: number }) {
  const [at, setAt] = useState(now);
  useEffect(() => {
    const tick = () => setAt(Date.now());
    tick();
    const id = window.setInterval(tick, 30_000);
    return () => window.clearInterval(id);
  }, []);
  return <>{startsInText(startsAt, at)}</>;
}
