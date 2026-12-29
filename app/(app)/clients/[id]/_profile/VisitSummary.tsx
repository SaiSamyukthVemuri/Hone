import { PendingLink } from "@/components/pending-link";
import { COVER_LINK, INTERACTIVE_CARD, cx } from "@/components/ui/control-base";
import { formatTimeForStudio, type TimeFormat } from "@/lib/booking/tz";
import { formatStudioDate } from "@/lib/clients/last-visit";
import type { LastVisit, NextAppointment } from "@/lib/clients/profile-visits";

type Props = {
  clientId: string;
  lastVisit: LastVisit | null;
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
      className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:gap-3"
    >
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
          <p className={EMPTY}>Not booked</p>
        )}
      </div>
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
          <p className={EMPTY}>No visits</p>
        )}
      </div>
      <div data-testid="profile-charted-sessions" className={cx(CELL, "max-sm:col-span-2 max-sm:flex-row max-sm:items-center max-sm:justify-between")}>
        <Label>Charted sessions</Label>
        {chartedSessionsUnavailable ? (
          <p className={EMPTY}>Unavailable</p>
        ) : (
          <p className={`${VALUE} tabular-nums`}>{chartedSessions}</p>
        )}
      </div>
    </section>
  );
}
