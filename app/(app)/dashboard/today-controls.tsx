"use client";

import { Fragment, type ReactNode } from "react";
import { buttonClasses } from "@/components/ui/button";
import { DISCLOSURE_ROW_FEEDBACK, cx } from "@/components/ui/control-base";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useMountedByClient } from "@/components/motion/mounted-by-client";
import { useAppHeaderHeight } from "@/components/use-app-header-height";
import { PanelScroller } from "./panel-scroller";
import { useTodayList } from "./today-context";
import { TODAY_LIST_ID } from "./today-list";

const VIEWS = [
  { key: "compact", label: "Compact" },
  { key: "detailed", label: "Detailed" },
] as const;

export function TodayHeading({ title, dateLabel, dayNavigation, scopeChoice }: {
  title: ReactNode;
  dateLabel: ReactNode;
  dayNavigation: ReactNode;
  scopeChoice: ReactNode;
}) {
  const { heading, now } = useTodayList();
  const headerHeight = useAppHeaderHeight();
  const awayFromNow = now.exists && !now.inView;
  return (
    <div data-testid="today-heading" className="contents lg:flex lg:min-h-[44px] lg:flex-none lg:flex-wrap lg:items-center lg:gap-x-4 lg:gap-y-2 lg:border-b lg:border-line lg:px-4 lg:py-3">
      <div
        ref={heading}
        style={{ top: headerHeight }}
        className="flex items-center justify-between gap-1 max-lg:sticky max-lg:z-20 max-lg:flex-wrap max-lg:rounded-t-xl max-lg:border-b max-lg:border-line max-lg:bg-surface max-lg:py-2 max-lg:pr-2 max-lg:pl-4 lg:flex-1 lg:basis-72 lg:gap-2"
      >
        <div className="grid min-w-0 flex-1 basis-20 items-center">
          {title}
          <div className={cx("col-start-1 row-start-2 min-w-0", awayFromNow && "invisible")}>{dateLabel}</div>
          {now.exists && (
            <button
              type="button"
              data-testid="today-jump-to-now"
              onClick={now.jump}
              className={buttonClasses({ variant: "quiet", size: "sm", className: cx("z-10 col-start-1 row-start-2 -my-3 -ml-3 justify-self-start", !awayFromNow && "invisible") })}
            >
              Jump to now
            </button>
          )}
        </div>
        {dayNavigation}
      </div>
      {scopeChoice && <div className="flex max-lg:border-b max-lg:border-line max-lg:px-4 max-lg:py-2">{scopeChoice}</div>}
    </div>
  );
}

export function TodayRows({ visits }: { visits: ReadonlyArray<{ id: string; visit: ReactNode }> }) {
  const { list, lines, toggleFold, view, chooseView, openedByServer, openingScript } = useTodayList();
  const mountedByClient = useMountedByClient();
  const byId = new Map(visits.map(({ id, visit }) => [id, visit]));
  // Constraint: all lines are one list with keys, so a visit that moves keeps what is open or typed in it.
  return (
    <>
      <PanelScroller testId={TODAY_LIST_ID} box={list} placing={openedByServer}>
        <ul className="divide-y divide-line">
          {lines.map((line) => "visit" in line ? <Fragment key={line.visit}>{byId.get(line.visit)}</Fragment> : (
            <li key={line.fold}>
              <button
                type="button"
                data-testid={`today-${line.fold}`}
                aria-expanded={line.shown}
                onClick={() => toggleFold(line.fold)}
                className={cx("flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2 text-left text-sm text-fg-muted", DISCLOSURE_ROW_FEEDBACK)}
              >
                <span>{line.label}</span>
                <span className="flex-none">{line.shown ? "Hide" : "Show"}</span>
              </button>
            </li>
          ))}
        </ul>
        {lines.some((line) => "visit" in line) && (
          <div className="flex justify-end border-t border-line px-4 py-2">
            <SegmentedControl kind="buttons" label="How much each visit shows" data-testid="today-view" compact value={view} onChange={chooseView} items={VIEWS} />
          </div>
        )}
      </PanelScroller>
      {!mountedByClient && <script dangerouslySetInnerHTML={{ __html: openingScript }} />}
    </>
  );
}
