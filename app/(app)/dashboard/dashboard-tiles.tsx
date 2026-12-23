import { Suspense, type ReactNode } from "react";

import type { DataTone } from "@/components/ui/data-tone";
import { MetricTile, MetricTileSkeleton, type MetricTileFoot } from "@/components/ui/metric-tile";
import { cx } from "@/components/ui/control-base";
import { ContentSwap } from "@/components/motion/content-swap";
import { formatTimeForStudio, localDateString, addDays, type TimeFormat } from "@/lib/booking/tz";
import { formatInsightHours } from "@/lib/calendar/time-insights";
import type { ChartedWithin24hMetrics } from "@/lib/dashboard/practice-metrics";
import type { CHECK_UNAVAILABLE } from "@/lib/dashboard/needs-attention-model";
import type { NoOpenTime, OpenTime } from "@/lib/dashboard/open-time";
import { NO_NEXT_BOOKING_HREF } from "@/lib/dashboard/no-next-visit";
import type { DayMinutes, DaysAhead, TodayTile } from "@/lib/dashboard/tile-figures";
import { UNFINISHED_VIEW_ALL_HREF } from "@/lib/dashboard/unfinished-visits";
import { lengthUnlessNamed } from "@/lib/dashboard/visit-length";

import { StartsIn } from "./starts-in";

const GRID = "grid min-w-0 grid-cols-2 gap-3";
const WIDE = "col-span-2";
const COULD_NOT_READ = "Reload to try again.";
const SMALL = "text-xs font-normal tracking-normal text-fg-muted";

type Failable<T> = Promise<T | null>;

export type TileClock = { now: Date; timezone: string; timeFormat: TimeFormat };
type AheadProps = { ahead: Failable<DaysAhead> | null; clock: TileClock; todayHref: string; calendarHref: string };
export type OwnerTilesProps = AheadProps & {
  mine: boolean;
  ownCalendars: boolean;
  openTime: Failable<OpenTime> | null;
  findTimeHref: string;
  unfinished: Failable<number> | null;
  attention: Failable<{ clients: number; items: number }> | null;
  noNextBooking: Failable<number> | null;
};
export type PractitionerTilesProps = AheadProps & {
  charting: Promise<ChartedWithin24hMetrics | typeof CHECK_UNAVAILABLE | null> | null;
  unfinished: Failable<number> | null;
};

function Slot({ label, tone, foot, wide = false, children }: { label: string; tone: DataTone; foot: MetricTileFoot; wide?: boolean; children: ReactNode }) {
  const frame = <MetricTileSkeleton size="compact" label={label} tone={tone} foot={foot} className={wide ? `h-full ${WIDE}` : "h-full"} />;
  return children ? <Suspense fallback={frame}>{children}</Suspense> : frame;
}

const Arrived = ({ wide = false, children }: { wide?: boolean; children: ReactNode }) => <ContentSwap reveal className={wide ? `grid min-w-0 ${WIDE}` : "grid min-w-0"}>{children}</ContentSwap>;

const Count = ({ value, word }: { value: number; word: string }) => <span className="inline-flex items-baseline gap-1.5">{value}{" "}<span className={SMALL}>{word}</span></span>;

const daysFromToday = (date: Date, clock: TileClock) => {
  const today = localDateString(clock.now, clock.timezone);
  const day = localDateString(date, clock.timezone);
  return day === today ? 0 : day === addDays(today, 1) ? 1 : 2;
};
const weekday = (date: Date, clock: TileClock, style: "long" | "short") => new Intl.DateTimeFormat("en-US", { timeZone: clock.timezone, weekday: style }).format(date);

const dailyBars = (days: readonly DayMinutes[]) => ({ values: days.map((d) => d.minutes), shape: "bars" as const, label: days.map((d) => `${d.label}: ${formatInsightHours(d.minutes)}`).join(", ") });

function todayAside(t: TodayTile): string {
  return [
    t.toFinish > 0 ? `${t.toFinish} to finish` : t.total > 0 && t.remaining === 0 ? "Day finished" : null,
    t.noShows > 0 ? `${t.noShows} ${t.noShows === 1 ? "no-show" : "no-shows"}` : null,
  ].filter(Boolean).join(" · ");
}

async function TodayCard({ ahead, label, href }: { ahead: Failable<DaysAhead>; label: string; href: string }) {
  const t = (await ahead)?.today ?? null;
  const none = t !== null && t.total === 0;
  return (
    <Arrived wide>
      <MetricTile
        size="compact"
        data-testid="tile-today"
        label={label}
        aside={t ? todayAside(t) : undefined}
        tone={t && !none ? "positive" : "neutral"}
        value={t === null ? null : none ? "No visits" : (
          <span className="flex flex-wrap gap-x-5">
            <Count value={t.total} word="booked" />{" "}
            <Count value={t.completed} word="completed" />{" "}
            {t.remaining > 0 ? <Count value={t.remaining} word="remaining" /> : t.toFinish > 0 ? <span className={cx(SMALL, "self-end leading-6")}>nothing left</span> : null}
          </span>
        )}
        unavailable={COULD_NOT_READ}
        progress={t && !none ? { shareBp: ((t.completed + t.noShows) * 10_000) / t.total, label: "Day progress" } : undefined}
        note={none ? "Nothing is booked today" : undefined}
        foot="progress"
        href={href}
      />
    </Arrived>
  );
}

async function NextCard({ ahead, label, clock, calendarHref }: { ahead: Failable<DaysAhead>; label: string; clock: TileClock; calendarHref: string }) {
  const a = await ahead;
  const next = a?.next ?? null;
  const starts = next ? new Date(next.startsAt) : null;
  const inDays = starts ? daysFromToday(starts, clock) : 0;
  return (
    <Arrived>
      <MetricTile
        size="compact"
        data-testid="tile-next"
        label={label}
        tone={next ? "result" : "neutral"}
        value={a === null ? null : starts ? formatTimeForStudio(starts, clock.timezone, clock.timeFormat) : "None booked"}
        unavailable={COULD_NOT_READ}
        note={next && starts ? (
          <span className="flex min-w-0 max-sm:flex-col max-sm:gap-1 sm:gap-1.5">
            <span className="shrink-0 font-medium text-fg">{inDays === 0 ? <StartsIn startsAt={next.startsAt} now={clock.now.getTime()} /> : inDays === 1 ? "Tomorrow" : weekday(starts, clock, "long")}</span>{" "}
            <span className="min-w-0 truncate">{[lengthUnlessNamed(next.service, next.minutes), next.service].filter(Boolean).join(" ")}</span>
          </span>
        ) : "In the next 7 days"}
        foot="history"
        href={next ? `/calendar/${next.id}` : calendarHref}
      />
    </Arrived>
  );
}

async function HoursCard({ ahead, label, href }: { ahead: Failable<DaysAhead>; label: string; href: string }) {
  const h = (await ahead)?.hours ?? null;
  return (
    <Arrived>
      <MetricTile
        size="compact"
        data-testid="tile-hours"
        label={label}
        tone="result"
        value={h ? formatInsightHours(h.minutes) : null}
        unavailable={COULD_NOT_READ}
        note={h ? `Today ${formatInsightHours(h.days[0]!.minutes)}` : undefined}
        history={h ? dailyBars(h.days) : undefined}
        foot="history"
        href={href}
      />
    </Arrived>
  );
}

const NO_OPEN_TIME: Record<NoOpenTime, { why: string; href?: string }> = {
  paused: { why: "New bookings are paused." },
  no_services: { why: "Add an active service first.", href: "/settings/services" },
  nobody: { why: "No one is assigned to a service." },
  no_hours: { why: "Set your working hours first.", href: "/settings/availability" },
};

async function OpenTimeCard({ openTime, label, clock, href }: { openTime: Failable<OpenTime>; label: string; clock: TileClock; href: string }) {
  const o = await openTime;
  const blocked = o && !o.known ? NO_OPEN_TIME[o.reason] : null;
  const open = o?.known ? o : null;
  const first = open?.firstStart ? new Date(open.firstStart) : null;
  return (
    <Arrived>
      <MetricTile
        size="compact"
        data-testid="tile-open-time"
        label={label}
        tone={open && first ? "comparison" : "neutral"}
        value={!open ? null : first ? formatInsightHours(open.minutes) : open.worksThisWeek ? "No openings" : "Closed"}
        unavailable={blocked?.why ?? COULD_NOT_READ}
        note={first ? `First ${daysFromToday(first, clock) === 0 ? "today" : weekday(first, clock, "short")} ${formatTimeForStudio(first, clock.timezone, clock.timeFormat)}` : open?.worksThisWeek ? "Fully booked" : "No working days"}
        history={open && first ? dailyBars(open.days) : undefined}
        foot="history"
        href={blocked?.href ?? href}
      />
    </Arrived>
  );
}

async function CountCard({ count, testId, label, note, noneNote, href }: { count: Failable<number>; testId: string; label: string; note: string; noneNote: string; href: string }) {
  const n = await count;
  return (
    <Arrived>
      <MetricTile
        size="compact"
        data-testid={testId}
        label={label}
        tone={n !== null && n > 0 ? "attention" : "neutral"}
        value={n === null ? null : String(n)}
        unavailable={COULD_NOT_READ}
        note={n === 0 ? noneNote : note}
        foot="note"
        href={href}
      />
    </Arrived>
  );
}

async function AttentionCard({ attention, label }: { attention: NonNullable<OwnerTilesProps["attention"]>; label: string }) {
  const a = await attention;
  return (
    <Arrived>
      <MetricTile
        size="compact"
        data-testid="tile-attention"
        label={label}
        tone={a !== null && a.items > 0 ? "attention" : "neutral"}
        value={a === null ? null : String(a.clients)}
        unavailable={COULD_NOT_READ}
        note={a === null ? undefined : a.items === 0 ? "Nothing right now" : `${a.items} ${a.items === 1 ? "item" : "items"}`}
        foot="note"
        href="#needs-attention"
      />
    </Arrived>
  );
}

async function ChartedCard({ charting, label }: { charting: NonNullable<PractitionerTilesProps["charting"]>; label: string }) {
  const read = await charting;
  const m = read !== null && typeof read === "object" ? read : null;
  const none = m !== null && m.completedCount === 0;
  return (
    <Arrived>
      <MetricTile
        size="compact"
        data-testid="tile-charted"
        label={label}
        tone={m === null || none ? "neutral" : m.chartedWithin24hCount < m.completedCount ? "attention" : "positive"}
        value={m ? (none ? "No visits" : `${m.chartedWithin24hCount} of ${m.completedCount}`) : null}
        unavailable={COULD_NOT_READ}
        note="Last 7 days"
        foot="note"
      />
    </Arrived>
  );
}

const UNFINISHED = { testId: "tile-unfinished", note: "Chart still open", noneNote: "Nothing to finish" };

export function OwnerTiles({ mine, ownCalendars, clock, ahead, todayHref, calendarHref, openTime, findTimeHref, unfinished, attention, noNextBooking }: OwnerTilesProps) {
  const who = mine ? "?who=mine" : "";
  const name = (own: string, all: string) => (mine ? own : all);
  const labels = {
    today: name("My appointments today", "Appointments today"),
    next: name("My next appointment", "Next appointment"),
    hours: name("My treatment hours, next 7 days", "Treatment hours, next 7 days"),
    open: ownCalendars ? name("My open time, next 7 days", "Open time, next 7 days") : "Open time, next 7 days",
    unfinished: name("My unfinished charting", "Unfinished charting"),
    attention: name("My clients needing attention", "Clients needing attention"),
    noNext: name("My clients with no next booking", "Clients with no next booking"),
  };
  return (
    <section aria-label="Today and the next 7 days" data-testid="dashboard-tiles" className={`${GRID} lg:grid-cols-4`}>
      <Slot label={labels.today} tone="positive" foot="progress" wide>{ahead && <TodayCard ahead={ahead} label={labels.today} href={todayHref} />}</Slot>
      <Slot label={labels.next} tone="result" foot="history">{ahead && <NextCard ahead={ahead} label={labels.next} clock={clock} calendarHref={calendarHref} />}</Slot>
      <Slot label={labels.hours} tone="result" foot="history">{ahead && <HoursCard ahead={ahead} label={labels.hours} href={calendarHref} />}</Slot>
      <Slot label={labels.open} tone="comparison" foot="history">{openTime && <OpenTimeCard openTime={openTime} label={labels.open} clock={clock} href={findTimeHref} />}</Slot>
      <Slot label={labels.unfinished} tone="attention" foot="note">{unfinished && <CountCard {...UNFINISHED} count={unfinished} label={labels.unfinished} href={UNFINISHED_VIEW_ALL_HREF + who} />}</Slot>
      <Slot label={labels.attention} tone="attention" foot="note">{attention && <AttentionCard attention={attention} label={labels.attention} />}</Slot>
      <Slot label={labels.noNext} tone="attention" foot="note">{noNextBooking && <CountCard testId="tile-no-next-booking" count={noNextBooking} label={labels.noNext} note="Nothing booked" noneNote="No one to rebook" href={NO_NEXT_BOOKING_HREF + who} />}</Slot>
    </section>
  );
}

export function PractitionerTiles({ clock, ahead, todayHref, calendarHref, charting, unfinished }: PractitionerTilesProps) {
  return (
    <section aria-label="My day and the next 7 days" data-testid="dashboard-tiles" className={`${GRID} sm:grid-cols-3`}>
      <Slot label="My appointments today" tone="positive" foot="progress" wide>{ahead && <TodayCard ahead={ahead} label="My appointments today" href={todayHref} />}</Slot>
      <Slot label="My next appointment" tone="result" foot="history">{ahead && <NextCard ahead={ahead} label="My next appointment" clock={clock} calendarHref={calendarHref} />}</Slot>
      <Slot label="My treatment hours, next 7 days" tone="result" foot="history">{ahead && <HoursCard ahead={ahead} label="My treatment hours, next 7 days" href={calendarHref} />}</Slot>
      <Slot label="Charted within 24 hours" tone="positive" foot="note">{charting && <ChartedCard charting={charting} label="Charted within 24 hours" />}</Slot>
      <Slot label="My unfinished charting" tone="attention" foot="note">{unfinished && <CountCard {...UNFINISHED} count={unfinished} label="My unfinished charting" href={UNFINISHED_VIEW_ALL_HREF} />}</Slot>
    </section>
  );
}
