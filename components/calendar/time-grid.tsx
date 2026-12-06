// The calendar time grid's presentation, shared by the owner/practitioner
// Calendar (Week and team Day: calendar/page.tsx + DayColumn) and the
// receptionist desk grid (app/(desk)/desk/DeskTimeGrid). Data-free: it draws
// the time rail, a day column's frame (today wash, now-line slot, hour and
// half-hour lines) and nothing else; each caller injects its own cards, empty
// cells, selection and drawer. Server-safe (no hooks), so the server-rendered
// calendar page can render the rail directly.
//
// Geometry: lib/calendar/grid-geometry.ts (1 px = 1 minute from HOUR_START).

import type { ComponentPropsWithRef, ReactNode } from "react";
import { formatHourLabel, GRID_HEIGHT, HOUR_END, HOUR_START, ROW_HEIGHT_PX, ROW_MINUTES, VISIBLE_MINUTES } from "@/lib/calendar/grid-geometry";

/** The left time rail. Time rail uses the calendar's OWN positioning model: a
 * relative (here sticky) explicit-height column with each hour label absolutely
 * positioned at its top offset, exactly how a day column places its grid lines
 * and event cards. The earlier flow-based rail (block cells relying on grid-row
 * stretch) rendered blank in production three times despite correct markup;
 * absolute positioning removes the dependency on grid-row stretch entirely.
 * Row math: top = (h - HOUR_START) * 2 * ROW_HEIGHT_PX lines each label up with
 * the column hour boundaries. `className` carries the caller's sticky / z-order
 * and background; `sticky` (a positioned value) still establishes the
 * positioning context the absolute labels rely on. */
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
  /** The now-line, when the caller shows one (today's column only). */
  nowLine?: ReactNode;
  /** Decorative layers that sit under the hour lines (availability tint, working band). */
  underlay?: ReactNode;
};

/** One day (or one practitioner's day) column: an explicit-height positioning context with the today wash, the now-line, the caller's
 * underlay, and the hour / half-hour lines, in that paint order, then the caller's own content (empty-slot targets, selection, cards). */
export function CalendarColumnFrame({ isToday, nowLine, underlay, children, className, style, ...rest }: FrameProps) {
  return (
    <div
      {...rest}
      className={`relative border-l border-neutral-300 dark:border-neutral-700${className ? ` ${className}` : ""}`}
      style={{ ...style, height: GRID_HEIGHT }}
    >
      {/* Today's column gets a faint cool (sky) wash, Google-style, so the
          current day is easy to spot at a glance and reads as distinct from
          the neutral-gray "unavailable" tint. Sits at the very bottom so the
          availability tint and events read on top. pointer-events-none;
          never blocks clicks; no ring / badge / extra height. */}
      {isToday && (
        <div
          aria-hidden
          // PR #194 (Chloe iPad feedback): stronger wash than the
          // original sky-50/70, which washed out entirely on iPad
          // brightness/color profiles. Events still read on top.
          className="pointer-events-none absolute inset-0 z-0 bg-sky-200/60 dark:bg-sky-900/40"
        />
      )}

      {/* Horizontal "Now" line. Rendered only on today's column so
          past/future columns never see it. Its position is computed
          in the same studio timezone the grid uses; the line hides
          when the current time falls outside HOUR_START..HOUR_END.
          Updates every minute via a small client interval. */}
      {nowLine}

      {underlay}

      {/* Hour / half-hour grid lines: soft and low-contrast (Google-like).
          Hour boundaries (even rows) are faintly visible; the :30 lines are
          nearly invisible. */}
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
