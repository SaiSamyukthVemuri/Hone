"use client";

import { withDashboardRebook } from "@/lib/calendar/dashboard-rebook";
import { useDashboardRebook } from "./dashboard-rebook-context";

import Link from "next/link";
import { announceMiniPick } from "@/lib/calendar/mini-pick";
import { useState } from "react";
import {
  dayOfMonth,
  firstOfNextMonthString,
  firstOfPreviousMonthString,
  isInMonth,
  monthGridDates,
  monthYearLabel,
} from "@/lib/booking/month-grid";
import { miniCalendarHref, withSelection } from "@/lib/calendar/practitioner-selection";

const WEEKDAYS = ["S", "M", "T", "W", "T", "F", "S"] as const;

export function CalendarMiniMonth({
  anchorDate,
  selectedDate,
  today,
  view,
  selectionParam,
  timeGrid = false,
}: {
  anchorDate: string;
  selectedDate: string | null;
  today: string;
  view: "day" | "week" | "month";
  selectionParam: string | undefined;
  timeGrid?: boolean;
}) {
  const rebook = useDashboardRebook();
  const [shown, setShown] = useState(anchorDate);
  const [seenAnchor, setSeenAnchor] = useState(anchorDate);
  if (seenAnchor !== anchorDate) {
    setSeenAnchor(anchorDate);
    setShown(anchorDate);
  }
  const cells = monthGridDates(shown);
  const gridParam = timeGrid ? "&layout=grid" : "";
  return (
    <section data-testid="calendar-mini-month" aria-label="Pick a date" className="select-none">
      <div className="mb-1 flex items-center justify-between">
        <button
          type="button"
          data-testid="calendar-mini-prev"
          aria-label="Previous month"
          onClick={() => setShown(firstOfPreviousMonthString(shown))}
          className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-neutral-100 dark:hover:bg-neutral-900"
        >
          ‹
        </button>
        <div className="flex items-center gap-2">
          <div data-testid="calendar-mini-label" className="text-sm font-medium">
            {monthYearLabel(shown)}
          </div>
          <Link
            href={withDashboardRebook(withSelection(miniCalendarHref(view, today) + gridParam, selectionParam), rebook)}
            scroll={false}
            data-testid="calendar-mini-today"
            onClick={() => {
              setShown(today);
              announceMiniPick(today);
            }}
            className="rounded-md border border-neutral-300 px-2 py-0.5 text-[11px] font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
          >
            Today
          </Link>
        </div>
        <button
          type="button"
          data-testid="calendar-mini-next"
          aria-label="Next month"
          onClick={() => setShown(firstOfNextMonthString(shown))}
          className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-neutral-100 dark:hover:bg-neutral-900"
        >
          ›
        </button>
      </div>
      <div className="grid grid-cols-7 text-center text-[10px] font-medium uppercase text-neutral-500" aria-hidden="true">
        {WEEKDAYS.map((d, i) => (
          <div key={i} className="py-1">{d}</div>
        ))}
      </div>
      <div className="grid grid-cols-7 text-center text-xs">
        {cells.map((date) => {
          const inMonth = isInMonth(date, shown);
          const isToday = date === today;
          const isAnchor = selectedDate !== null && date === selectedDate;
          return (
            <Link
              key={date}
              href={withDashboardRebook(withSelection(miniCalendarHref(view, date) + gridParam, selectionParam), rebook)}
              scroll={false}
              data-testid="calendar-mini-day"
              onClick={() => announceMiniPick(date)}
              data-date={date}
              data-mini-today={isToday ? "true" : undefined}
              data-mini-selected={isAnchor ? "true" : undefined}
              aria-label={`${date}${isToday ? ", today" : ""}${isAnchor ? ", selected" : ""}`}
              aria-current={isAnchor ? "date" : undefined}
              className={[
                "mx-auto my-0.5 flex h-7 w-7 items-center justify-center rounded-full tabular-nums",
                isAnchor ? "bg-sky-600 font-semibold text-white dark:bg-sky-500" : "",
                isToday ? "ring-2 ring-sky-600 ring-offset-1 ring-offset-white dark:ring-sky-400 dark:ring-offset-neutral-950" : "",
                isToday && !isAnchor ? "font-semibold text-sky-700 dark:text-sky-300" : "",
                !isAnchor && !isToday
                  ? inMonth
                    ? "text-neutral-800 hover:bg-neutral-100 dark:text-neutral-200 dark:hover:bg-neutral-900"
                    : "text-neutral-400 hover:bg-neutral-100 dark:text-neutral-600 dark:hover:bg-neutral-900"
                  : "",
              ].join(" ")}
            >
              {dayOfMonth(date)}
            </Link>
          );
        })}
      </div>
    </section>
  );
}
