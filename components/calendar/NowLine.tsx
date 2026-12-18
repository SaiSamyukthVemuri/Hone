"use client";

import { useEffect, useState } from "react";
import { HOUR_END, HOUR_START, VISIBLE_MINUTES } from "@/lib/calendar/grid-geometry";


type Props = {
  tz: string;
};

function minuteOfDayInTz(tz: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const h = parts.find((p) => p.type === "hour")?.value ?? "00";
  const m = parts.find((p) => p.type === "minute")?.value ?? "00";
  const hNum = parseInt(h, 10);
  const mNum = parseInt(m, 10);
  if (!Number.isFinite(hNum) || !Number.isFinite(mNum)) return 0;
  return hNum * 60 + mNum;
}

export function NowLine({ tz }: Props) {
  const [minute, setMinute] = useState<number | null>(null);

  useEffect(() => {
    function tick() {
      setMinute(minuteOfDayInTz(tz));
    }
    tick();
    const id = window.setInterval(tick, 60_000);
    return () => window.clearInterval(id);
  }, [tz]);

  if (minute == null) return null;

  const gridTopMinutes = HOUR_START * 60;
  const gridBottomMinutes = HOUR_END * 60;
  if (minute < gridTopMinutes || minute >= gridBottomMinutes) return null;

  const topPx = minute - gridTopMinutes;
  const safeTop = Math.max(0, Math.min(VISIBLE_MINUTES - 2, topPx));

  return (
    <div
      aria-hidden
      className="pointer-events-none absolute left-0 right-0 z-20"
      style={{ top: `${safeTop}px` }}
    >
      <div className="flex items-center gap-1">
        <span className="rounded-sm bg-neutral-900 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-white shadow-sm dark:bg-neutral-100 dark:text-neutral-900">
          Now
        </span>
        <div className="h-px flex-1 bg-neutral-900 dark:bg-neutral-100" />
      </div>
    </div>
  );
}
