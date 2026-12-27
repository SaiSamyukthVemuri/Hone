"use client";

import { Fragment, useEffect, useState, type ReactNode } from "react";
import { buttonClasses } from "@/components/ui/button";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useMountedByClient } from "@/components/motion/mounted-by-client";
import { useAppHeaderHeight } from "@/components/use-app-header-height";
import { PanelScroller } from "./panel-scroller";
import { useTodayList } from "./today-context";
import { TODAY_LIST_ID } from "./today-list";
import { TODAY_BAR_ID } from "./today-position";

const VIEWS = [
  { key: "compact", label: "Compact" },
  { key: "detailed", label: "Detailed" },
] as const;

export function TodayHeading({ title, dateLabel, dayNavigation, scopeChoice, hasVisits }: {
  title: ReactNode;
  dateLabel: ReactNode;
  dayNavigation: ReactNode;
  scopeChoice: ReactNode;
  hasVisits: boolean;
}) {
  const { now, view, chooseView } = useTodayList();
  const headerHeight = useAppHeaderHeight();
  const titleSeen = usePageTitleSeen();
  const awayFromNow = now.exists && !now.inView;
  return (
    <div data-testid="today-heading" className="contents panel:flex panel:min-h-[44px] panel:flex-none panel:flex-wrap panel:items-center panel:gap-x-4 panel:gap-y-2 panel:border-b panel:border-line panel:px-4 panel:py-2">
      <div
        data-testid={TODAY_BAR_ID}
        style={{ top: headerHeight }}
        suppressHydrationWarning
        className={cx("flex items-center justify-between gap-1 page:sticky page:z-20 page:flex-wrap page:border-b page:border-line page:bg-surface page:py-2 page:pr-2 page:pl-4 panel:grow panel:gap-2", titleSeen && "page:rounded-t-xl")}
      >
        <div className="grid min-w-0 flex-1 basis-20 items-center">
          <div className="flex min-w-0 items-center gap-2">
            {title}
            <BackToTop needed={!titleSeen} />
          </div>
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
      {(scopeChoice || hasVisits) && (
        <div className="flex flex-wrap items-center justify-between gap-2 page:border-b page:border-line page:px-3 page:py-1.5 [&_a]:px-2.5 [&_button]:px-2.5 max-sm:[&_a]:px-2 max-sm:[&_button]:px-2 panel:grow">
          {scopeChoice}
          {hasVisits && (
            <SegmentedControl kind="buttons" label="How much each visit shows" data-testid="today-view" className="ml-auto shrink-0" compact value={view} onChange={chooseView} items={VIEWS} />
          )}
        </div>
      )}
    </div>
  );
}

function usePageTitleSeen(): boolean {
  const [titleSeen, setTitleSeen] = useState(true);
  useEffect(() => {
    const title = document.querySelector("h1");
    if (!title || typeof IntersectionObserver === "undefined") return;
    const seen = new IntersectionObserver((entries) => setTitleSeen(entries.at(-1)?.isIntersecting ?? true));
    seen.observe(title);
    return () => seen.disconnect();
  }, []);
  return titleSeen;
}

function BackToTop({ needed }: { needed: boolean }) {
  return (
    <button
      type="button"
      data-testid="today-back-to-top"
      aria-label="Back to the top of the page"
      onClick={() => {
        const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
        window.scrollTo({ top: 0, behavior });
      }}
      className={cx("relative z-10 -my-1 inline-flex size-7 flex-none cursor-pointer items-center justify-center rounded-full bg-surface-sunken text-fg after:absolute after:-inset-2 panel:hidden", FOCUS_RING, !needed && "invisible")}
    >
      <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4 fill-none stroke-current stroke-2">
        <path d="M8 13V3M4 7l4-4 4 4" />
      </svg>
    </button>
  );
}

export function TodayRows({ visits }: { visits: ReadonlyArray<{ id: string; visit: ReactNode }> }) {
  const { list, openedByServer, openingScript } = useTodayList();
  const mountedByClient = useMountedByClient();
  return (
    <>
      <PanelScroller testId={TODAY_LIST_ID} box={list} placing={openedByServer}>
        <ul className="divide-y divide-line">
          {visits.map(({ id, visit }) => <Fragment key={id}>{visit}</Fragment>)}
        </ul>
      </PanelScroller>
      {!mountedByClient && <script dangerouslySetInnerHTML={{ __html: openingScript }} />}
    </>
  );
}
