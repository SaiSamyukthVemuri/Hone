import { withDashboardRebook, type RebookOrigin } from "@/lib/calendar/dashboard-rebook";
import { Suspense, type ReactNode } from "react";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { CalendarViewToggle } from "./ViewToggle";
import { CalendarAutoRefresh, type ChangeProbeProps } from "./CalendarAutoRefresh";

type Props = {
  rebook?: RebookOrigin | null;
  view: "day" | "week" | "month";
  rangeLabel: string;
  timezone: string;
  weekHref: string;
  monthHref: string;
  dayHref?: string;
  prevHref: string;
  todayHref: string;
  nextHref: string;
  upcomingHref: string;
  reviewAssignmentsHref?: Promise<string | undefined>;
  hideStepNavOnMobile: boolean;
  changeProbe?: ChangeProbeProps;
  children?: ReactNode;
};

const TOOL = buttonClasses({ size: "sm" });
const STEP_LINK =
  "flex h-11 w-11 pointer-fine:h-9 pointer-fine:w-9 items-center justify-center text-lg leading-none hover:bg-surface-sunken active:bg-line";

export function CalendarToolbar({
  rebook,
  view,
  rangeLabel,
  timezone,
  weekHref,
  monthHref,
  dayHref,
  prevHref: prevUrl,
  todayHref: todayUrl,
  nextHref: nextUrl,
  upcomingHref,
  reviewAssignmentsHref,
  hideStepNavOnMobile,
  changeProbe,
  children,
}: Props) {
  const todayHref = withDashboardRebook(todayUrl, rebook);
  const prevHref = withDashboardRebook(prevUrl, rebook);
  const nextHref = withDashboardRebook(nextUrl, rebook);
  return (
    <header className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
      <CalendarAutoRefresh probe={changeProbe} />
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{rangeLabel}</h1>
        <p className="mt-0.5 text-xs text-fg-muted">{timezone}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <CalendarViewToggle
          currentView={view}
          weekHref={withDashboardRebook(weekHref, rebook)}
          monthHref={withDashboardRebook(monthHref, rebook)}
          dayHref={dayHref && withDashboardRebook(dayHref, rebook)}
        />

        <div
          className={`items-center gap-2 ${hideStepNavOnMobile ? "hidden md:flex" : "flex"}`}
        >
          <PendingLink
            href={todayHref}
            data-testid="calendar-today"
            pendingLabel="Loading calendar…"
            className={TOOL}
          >
            Today
          </PendingLink>
          <div className="flex overflow-hidden rounded-md border border-line-strong bg-surface">
            <PendingLink
              href={prevHref}
              aria-label="Previous"
              data-testid="calendar-prev"
              pendingLabel="Loading calendar…"
              className={STEP_LINK}
            >
              ‹
            </PendingLink>
            <PendingLink
              href={nextHref}
              aria-label="Next"
              data-testid="calendar-next"
              pendingLabel="Loading calendar…"
              className={`border-l border-line-strong ${STEP_LINK}`}
            >
              ›
            </PendingLink>
          </div>
        </div>

        <PendingLink
          href={upcomingHref}
          data-testid="calendar-upcoming"
          pendingLabel="Opening upcoming…"
          className={TOOL}
        >
          Upcoming
        </PendingLink>
        {children}
        {reviewAssignmentsHref && (
          <Suspense fallback={null}>
            <ReviewAssignments target={reviewAssignmentsHref} />
          </Suspense>
        )}
      </div>
    </header>
  );
}

async function ReviewAssignments({ target }: { target: Promise<string | undefined> }) {
  const href = await target;
  if (!href) return <span hidden data-testid="calendar-review-unavailable" />;
  return (
    <PendingLink
      href={href}
      data-testid="calendar-review-assignments"
      pendingLabel="Opening review…"
      className={TOOL}
    >
      Review practitioner assignments
    </PendingLink>
  );
}
