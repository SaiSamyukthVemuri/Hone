"use client";

import { useEffect, useState } from "react";
import { formatClockLabel, minutesNowInTz, type TimeFormat } from "@/lib/booking/tz";
import { HOUR_END, HOUR_START, VISIBLE_MINUTES } from "./calendar-constants";

function useGridMinute(tz: string): number | null {
  const [minute, setMinute] = useState<number | null>(null);

  useEffect(() => {
    function tick() {
      setMinute(minutesNowInTz(tz));
    }
    tick();
    const id = window.setInterval(tick, 60_000);
    return () => window.clearInterval(id);
  }, [tz]);

  if (minute === null || minute < HOUR_START * 60 || minute >= HOUR_END * 60) return null;
  return minute;
}

function topFor(minute: number): string {
  return `${Math.max(0, Math.min(VISIBLE_MINUTES - 2, minute - HOUR_START * 60))}px`;
}

export function NowLine({ tz }: { tz: string }) {
  const minute = useGridMinute(tz);
  if (minute === null) return null;

  return (
    <>
      <div aria-hidden data-now-line="" className="pointer-events-none absolute inset-x-0 z-[8] h-0.5 -translate-y-1/2 bg-fg" style={{ top: topFor(minute) }} />
      <div aria-hidden className="pointer-events-none absolute inset-x-0 z-[12]" style={{ top: topFor(minute) }}>
        <div className="h-0.5 -translate-y-1/2 bg-fg/20" />
        <span data-now-dot="" className="absolute left-0 top-0 size-2 -translate-y-1/2 rounded-full bg-fg ring-1 ring-surface" />
      </div>
    </>
  );
}

export function NowTime({ tz, timeFormat }: { tz: string; timeFormat: TimeFormat }) {
  const minute = useGridMinute(tz);
  if (minute === null) return null;
  const clock = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
  const hour = Math.floor((minute + 4) / 60);
  const cutsHour = hour < HOUR_END && minute + 4 - hour * 60 < 32;

  return (
    <>
      {cutsHour && (
        <span aria-hidden data-covered-hour="" className="pointer-events-none absolute inset-x-0 z-[1] h-5 bg-surface" style={{ top: `${(hour - HOUR_START) * 60 + 2}px` }} />
      )}
      <span
        aria-hidden
        data-now-time=""
        className="pointer-events-none absolute right-2 z-[1] -translate-y-1/2 whitespace-nowrap rounded-full bg-fg px-1.5 py-0.5 text-[11px] font-semibold leading-tight tabular-nums text-on-accent"
        style={{ top: topFor(minute) }}
      >
        {formatClockLabel(clock, timeFormat).replace(/ [AP]M$/, "")}
      </span>
    </>
  );
}
