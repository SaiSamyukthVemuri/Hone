import { PendingLink } from "@/components/pending-link";
import { COVER_LINK, INTERACTIVE_CARD, cx } from "@/components/ui/control-base";
import { formatTimeForStudio, type TimeFormat } from "@/lib/booking/tz";
import { formatStudioDate } from "@/lib/clients/last-visit";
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
  return formatStudioDate(iso, tz);
}

function time(iso: string, tz: string, format: TimeFormat): string {
  return formatTimeForStudio(new Date(iso), tz, format);
}

const CELL = "relative flex min-w-0 flex-col gap-1 rounded-xl border border-line bg-surface px-4 py-3";
const OPENS = cx(CELL, INTERACTIVE_CARD);
const VALUE = "text-base font-semibold leading-7 tracking-tight text-fg md:text-xl";
const LINKED = cx(VALUE, "static! w-fit rounded-xl [overflow-wrap:anywhere]", COVER_LINK);
const EMPTY = "text-base font-medium leading-7 text-fg-muted";
const SUB = "text-xs text-fg-muted [overflow-wrap:anywhere]";

function Label({ children }: { children: string }) {
  return <h2 className="text-xs text-fg-muted">{children}</h2>;
}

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
      className="grid grid-cols-2 gap-2 md:gap-3 lg:grid-cols-4"
    >
      <div data-testid="profile-last-visit" className={lastVisitHref ? OPENS : CELL}>
        <Label>Last visit</Label>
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
      <div data-testid="profile-last-charted-treatment" className={lastChartedAt && lastChartedSessionId ? OPENS : CELL}>
        <Label>Last charted treatment</Label>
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
      <div data-testid="profile-next-appointment" className={next ? OPENS : CELL}>
        <Label>Next appointment</Label>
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
        <Label>Charted sessions</Label>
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
