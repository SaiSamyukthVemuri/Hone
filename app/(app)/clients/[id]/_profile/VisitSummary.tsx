import { PendingLink } from "@/components/pending-link";
import { SectionLabel } from "@/components/ui/section-label";
import { formatTimeForStudio, localLongDate, type TimeFormat } from "@/lib/booking/tz";
import type { LastVisit, NextAppointment } from "@/lib/clients/profile-visits";

type Props = {
  clientId: string;
  lastVisit: LastVisit | null;
  lastChartedAt: string | null;
  lastChartedSessionId: string | null;
  lastChartedUnavailable?: boolean;
  next: NextAppointment | null;
  timezone: string;
  timeFormat: TimeFormat;
};

function when(iso: string, tz: string, format: TimeFormat): string {
  const d = new Date(iso);
  return `${localLongDate(d, tz)}, ${formatTimeForStudio(d, tz, format)}`;
}

const VALUE = "mt-0.5 text-sm font-medium text-neutral-900 dark:text-neutral-100";
const EMPTY = "mt-0.5 text-sm text-neutral-500";

export function VisitSummary({
  clientId,
  lastVisit,
  lastChartedAt,
  lastChartedSessionId,
  lastChartedUnavailable = false,
  next,
  timezone,
  timeFormat,
}: Props) {
  const lastVisitHref = lastVisit
    ? lastVisit.kind === "session"
      ? `/clients/${clientId}/sessions/${lastVisit.id}`
      : `/calendar/${lastVisit.id}`
    : null;
  return (
    <section
      aria-label="Visits"
      className="grid gap-4 rounded-lg border border-neutral-200 p-5 dark:border-neutral-800 sm:grid-cols-3"
    >
      <div data-testid="profile-last-visit">
        <SectionLabel as="h2" size="caption">
          Last visit
        </SectionLabel>
        {lastVisit && lastVisitHref ? (
          <PendingLink href={lastVisitHref} className={`${VALUE} block underline-offset-2 hover:underline`}>
            {when(lastVisit.at, timezone, timeFormat)}
          </PendingLink>
        ) : (
          <p className={EMPTY}>No visit recorded in Hone</p>
        )}
      </div>
      <div data-testid="profile-last-charted-treatment">
        <SectionLabel as="h2" size="caption">
          Last charted treatment
        </SectionLabel>
        {lastChartedAt && lastChartedSessionId ? (
          <PendingLink
            href={`/clients/${clientId}/sessions/${lastChartedSessionId}`}
            className={`${VALUE} block underline-offset-2 hover:underline`}
          >
            {when(lastChartedAt, timezone, timeFormat)}
          </PendingLink>
        ) : lastChartedUnavailable ? (
          <p className={EMPTY} data-testid="profile-last-charted-unavailable">
            Unavailable
          </p>
        ) : (
          <p className={EMPTY}>Not recorded</p>
        )}
      </div>
      <div data-testid="profile-next-appointment">
        <SectionLabel as="h2" size="caption">
          Next appointment
        </SectionLabel>
        {next ? (
          <PendingLink href={`/calendar/${next.id}`} className={`${VALUE} block underline-offset-2 hover:underline`}>
            {when(next.at, timezone, timeFormat)}
          </PendingLink>
        ) : (
          <p className={EMPTY}>None booked</p>
        )}
      </div>
    </section>
  );
}
