import { PendingLink } from "@/components/pending-link";
import { SectionLabel } from "@/components/ui/section-label";
import { formatLocalDateLabel, formatTimeForStudio, localDateString, type TimeFormat } from "@/lib/booking/tz";
import type { LastVisit, NextAppointment } from "@/lib/clients/profile-visits";

type Props = {
  clientId: string;
  lastVisit: LastVisit | null;
  lastChartedAt: string | null;
  lastChartedSessionId: string | null;
  lastChartedDetail?: string | null;
  lastChartedUnavailable?: boolean;
  next: NextAppointment | null;
  chartedSessions: number;
  chartedSessionsUnavailable?: boolean;
  timezone: string;
  timeFormat: TimeFormat;
};

function day(iso: string, tz: string): string {
  return formatLocalDateLabel(localDateString(new Date(iso), tz));
}

function time(iso: string, tz: string, format: TimeFormat): string {
  return formatTimeForStudio(new Date(iso), tz, format);
}

const CELL = "flex min-w-0 flex-col bg-surface px-3 py-3 md:px-[17px] md:py-3.5 min-h-[71px] md:min-h-[78px]";
const VALUE = "mt-1 text-sm font-semibold leading-snug tracking-tight text-fg md:text-[15px]";
const LINKED = `${VALUE} block underline-offset-2 hover:underline [overflow-wrap:anywhere]`;
const EMPTY = "mt-1 text-sm font-semibold leading-snug text-fg-muted md:text-[15px]";
const SUB = "mt-0.5 text-[11px] leading-snug text-fg-muted [overflow-wrap:anywhere]";

export function VisitSummary({
  clientId,
  lastVisit,
  lastChartedAt,
  lastChartedSessionId,
  lastChartedDetail = null,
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
      data-testid="profile-visit-stats"
      className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line lg:grid-cols-[1fr_1fr_1fr_.76fr]"
    >
      <div data-testid="profile-last-visit" className={CELL}>
        <SectionLabel as="h2" size="caption">
          Last visit
        </SectionLabel>
        {lastVisit && lastVisitHref ? (
          <>
            <PendingLink href={lastVisitHref} className={LINKED}>
              {day(lastVisit.at, timezone)}
            </PendingLink>
            <p className={SUB}>{time(lastVisit.at, timezone, timeFormat)}</p>
          </>
        ) : (
          <>
            <p className={EMPTY}>No visits</p>
            <p className={SUB}>No visit recorded in Hone</p>
          </>
        )}
      </div>
      <div data-testid="profile-last-charted-treatment" className={CELL}>
        <SectionLabel as="h2" size="caption">
          Last charted treatment
        </SectionLabel>
        {lastChartedAt && lastChartedSessionId ? (
          <>
            <PendingLink href={`/clients/${clientId}/sessions/${lastChartedSessionId}`} className={LINKED}>
              {day(lastChartedAt, timezone)}
            </PendingLink>
            <p className={SUB}>{lastChartedDetail || time(lastChartedAt, timezone, timeFormat)}</p>
          </>
        ) : lastChartedUnavailable ? (
          <>
            <p className={EMPTY} data-testid="profile-last-charted-unavailable">
              Unavailable
            </p>
            <p className={SUB}>Treatment history could not be read</p>
          </>
        ) : (
          <>
            <p className={EMPTY}>Not charted</p>
            <p className={SUB}>No charted treatment yet</p>
          </>
        )}
      </div>
      <div data-testid="profile-next-appointment" className={CELL}>
        <SectionLabel as="h2" size="caption">
          Next appointment
        </SectionLabel>
        {next ? (
          <>
            <PendingLink href={`/calendar/${next.id}`} className={LINKED}>
              {day(next.at, timezone)}
            </PendingLink>
            <p className={SUB}>{time(next.at, timezone, timeFormat)}</p>
          </>
        ) : (
          <>
            <p className={EMPTY}>Not booked</p>
            <p className={SUB}>No upcoming appointment</p>
          </>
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
        <p className={SUB}>Recorded history</p>
      </div>
    </section>
  );
}
