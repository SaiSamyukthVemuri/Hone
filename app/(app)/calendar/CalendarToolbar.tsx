import { withDashboardRebook, type RebookOrigin } from "@/lib/calendar/dashboard-rebook";
import { PendingLink } from "@/components/pending-link";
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
  reviewAssignmentsHref?: string;
  hideStepNavOnMobile: boolean;
  changeProbe?: ChangeProbeProps;
};

const STEP_LINK =
  "flex h-11 w-11 pointer-fine:h-9 pointer-fine:w-9 items-center justify-center text-lg leading-none hover:bg-neutral-50 dark:hover:bg-neutral-900";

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
}: Props) {
  const todayHref = withDashboardRebook(todayUrl, rebook);
  const prevHref = withDashboardRebook(prevUrl, rebook);
  const nextHref = withDashboardRebook(nextUrl, rebook);
  return (
    <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <CalendarAutoRefresh probe={changeProbe} />
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{rangeLabel}</h1>
        <p className="mt-0.5 text-xs text-neutral-500">{timezone}</p>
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
            className="min-h-11 pointer-fine:min-h-0 inline-flex items-center rounded-md border border-neutral-300 px-3 py-1.5 font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
          >
            Today
          </PendingLink>
          <div className="flex overflow-hidden rounded-md border border-neutral-300 dark:border-neutral-700">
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
              className={`border-l border-neutral-300 dark:border-neutral-700 ${STEP_LINK}`}
            >
              ›
            </PendingLink>
          </div>
        </div>

        <PendingLink
          href={upcomingHref}
          data-testid="calendar-upcoming"
          pendingLabel="Opening upcoming…"
          className="min-h-11 pointer-fine:min-h-0 inline-flex items-center rounded-md border border-neutral-300 px-3 py-1.5 hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
        >
          Upcoming
        </PendingLink>
        {reviewAssignmentsHref && (
          <PendingLink
            href={reviewAssignmentsHref}
            data-testid="calendar-review-assignments"
            pendingLabel="Opening review…"
            className="min-h-11 pointer-fine:min-h-0 inline-flex items-center rounded-md border border-neutral-300 px-3 py-1.5 hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
          >
            Review practitioner assignments
          </PendingLink>
        )}
      </div>
    </header>
  );
}
