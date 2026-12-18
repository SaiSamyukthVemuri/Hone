
import type { ComponentPropsWithRef, ReactNode } from "react";
import { formatHourLabel, GRID_HEIGHT, HOUR_END, HOUR_START, ROW_HEIGHT_PX, ROW_MINUTES, VISIBLE_MINUTES } from "@/lib/calendar/grid-geometry";

export function CalendarTimeRail({ className }: { className: string }) {
  return (
    <div
      data-calendar-time-rail=""
      className={className}
      style={{ height: GRID_HEIGHT }}
    >
      {Array.from({ length: HOUR_END - HOUR_START }, (_, i) => HOUR_START + i).map(
        (h) => (
          <div
            key={h}
            style={{
              top: (h - HOUR_START) * 2 * ROW_HEIGHT_PX,
              height: 2 * ROW_HEIGHT_PX,
            }}
            className="absolute inset-x-0 border-b border-neutral-200 px-2 pt-1 text-right text-[11px] font-semibold uppercase tracking-wider text-neutral-700 dark:border-neutral-800 dark:text-neutral-200"
          >
            {formatHourLabel(h)}
          </div>
        ),
      )}
    </div>
  );
}

type FrameProps = ComponentPropsWithRef<"div"> & {
  isToday: boolean;
  nowLine?: ReactNode;
  underlay?: ReactNode;
};

export function CalendarColumnFrame({ isToday, nowLine, underlay, children, className, style, ...rest }: FrameProps) {
  return (
    <div
      {...rest}
      className={`relative border-l border-neutral-300 dark:border-neutral-700${className ? ` ${className}` : ""}`}
      style={{ ...style, height: GRID_HEIGHT }}
    >
      {isToday && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 z-0 bg-sky-200/60 dark:bg-sky-900/40"
        />
      )}

      {nowLine}

      {underlay}

      {Array.from(
        { length: VISIBLE_MINUTES / ROW_MINUTES },
        (_, i) => i,
      ).map((i) => (
        <div
          key={i}
          style={{
            top: i * ROW_HEIGHT_PX,
            height: ROW_HEIGHT_PX,
          }}
          className={
            "absolute inset-x-0 border-b " +
            (i % 2 === 1
              ? "border-neutral-100/70 dark:border-neutral-800/30"
              : "border-neutral-200/70 dark:border-neutral-800/60")
          }
        />
      ))}

      {children}
    </div>
  );
}
