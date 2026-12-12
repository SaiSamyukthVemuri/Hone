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
  chartedSessions: number;
  chartedSessionsUnavailable?: boolean;
  timezone: string;
  timeFormat: TimeFormat;
};

function when(iso: string, tz: string, format: TimeFormat): string {
  const d = new Date(iso);
  return `${localLongDate(d, tz)}, ${formatTimeForStudio(d, tz, format)}`;
}

const CELL = "flex min-w-0 flex-col gap-1 bg-surface px-4 py-3.5";
const VALUE = "text-base font-semibold tracking-tight text-fg";
const EMPTY = "text-base font-medium text-fg-muted";

export function VisitSummary({
  clientId,
  lastVisit,
  lastChartedAt,
  lastChartedSessionId,
  lastChartedUnavailable = false,
  next,
  chartedSessions,
  chartedSessionsUnavailable = false,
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
      className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line lg:grid-cols-4"
    >
      <div data-testid="profile-last-visit" className={CELL}>
        <SectionLabel as="h2" size="caption">
          Last visit
        </SectionLabel>
        {lastVisit && lastVisitHref ? (
          <PendingLink href={lastVisitHref} className={`${VALUE} block underline-offset-2 hover:underline [overflow-wrap:anywhere]`}>
            {when(lastVisit.at, timezone, timeFormat)}
          </PendingLink>
        ) : (
          <p className={EMPTY}>No visit recorded in Hone</p>
        )}
      </div>
      <div data-testid="profile-last-charted-treatment" className={CELL}>
        <SectionLabel as="h2" size="caption">
          Last charted treatment
        </SectionLabel>
        {lastChartedAt && lastChartedSessionId ? (
          <PendingLink
            href={`/clients/${clientId}/sessions/${lastChartedSessionId}`}
            className={`${VALUE} block underline-offset-2 hover:underline [overflow-wrap:anywhere]`}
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
      <div data-testid="profile-next-appointment" className={CELL}>
        <SectionLabel as="h2" size="caption">
          Next appointment
        </SectionLabel>
        {next ? (
          <PendingLink href={`/calendar/${next.id}`} className={`${VALUE} block underline-offset-2 hover:underline [overflow-wrap:anywhere]`}>
            {when(next.at, timezone, timeFormat)}
          </PendingLink>
        ) : (
          <p className={EMPTY}>None booked</p>
        )}
      </div>
      <div data-testid="profile-charted-sessions" className={CELL}>
        <SectionLabel as="h2" size="caption">
          Charted sessions
        </SectionLabel>
        {chartedSessionsUnavailable ? (
          <p className={EMPTY}>Unavailable</p>
        ) : (
          <p className={`${VALUE} tabular-nums`}>{chartedSessions}</p>
        )}
      </div>
    </section>
  );
}
