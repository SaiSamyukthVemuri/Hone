"use client";

import type { ReactNode } from "react";

import { scheduledFill } from "@/components/charts/trend-chart";
import { PendingContainerLink } from "@/components/pending-link";
import { CHART_MARK, FOCUS_RING, UI_TRANSITION, cx } from "@/components/ui/control-base";
import { DATA_COLOR } from "@/components/ui/data-tone";
import type { AheadDayView, AheadHours, AheadView } from "@/lib/finance/booked-ahead-view";

type ShownView = Extract<AheadView, { ok: true }>;

export const AHEAD_WEEK_SEGMENTS = "[&>*]:font-normal max-sm:flex max-sm:w-full max-sm:[&>*]:flex-auto max-sm:[&>*]:px-1 max-sm:[&>*]:text-xs";

export type AheadCardProps = {
  view: AheadView;
  controls: ReactNode;
  openDay: string | null;
  onDay: (date: string | null) => void;
  visitHref: (visitId: string, date: string) => string;
  foot?: ReactNode;
};

export function AheadFrame({ range, controls, children }: { range?: string; controls: ReactNode; children: ReactNode }) {
  return (
    <section data-testid="booked-ahead" className="flex flex-col gap-2 rounded-xl border border-line bg-surface px-4 pb-3.5 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h2 className="text-sm font-medium">Projected revenue</h2>
          {range && <p className="text-sm text-fg-muted">{range}</p>}
        </div>
        {controls}
      </div>
      {children}
    </section>
  );
}

export function nothingBooked(hours: AheadHours): string {
  if ("open" in hours) return `No appointments booked for these days. ${hours.open} open.`;
  return hours.note === "Closed" ? "No appointments booked for these days. Closed." : "No appointments booked for these days.";
}

export function AheadAmount({ view }: { view: ShownView }) {
  return (
    <p className="text-2xl/[30px] font-medium tracking-tight tabular-nums [overflow-wrap:anywhere]">
      {view.amount}{view.code && <> <span className="text-xs font-normal tracking-normal text-fg-muted">{view.code}</span></>}
    </p>
  );
}

export function AheadCard({ view, controls, openDay, onDay, visitHref, foot }: AheadCardProps) {
  const opened = view.ok ? view.days.find((d) => d.date === openDay && d.state === "booked") : undefined;
  return (
    <AheadFrame range={view.range} controls={controls}>
      {!view.ok ? (
        <p className="text-sm text-fg">{view.message}</p>
      ) : view.visits === 0 ? (
        <p className="text-sm text-fg">{nothingBooked(view.hours)}</p>
      ) : (
        <div className="grid gap-x-6 gap-y-3 sm:grid-cols-[196px_minmax(0,1fr)]">
          <Figures view={view} />
          <AheadBars days={view.days} openDay={opened?.date} onDay={onDay} />
        </div>
      )}
      {opened && <DayVisits day={opened} visitHref={visitHref} />}
      {foot}
    </AheadFrame>
  );
}

function Figures({ view }: { view: ShownView }) {
  const { hours } = view;
  const right = "max-sm:text-right";
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] content-start items-baseline gap-x-3 text-[13px]/[19px] tabular-nums sm:grid-cols-1">
      <AheadAmount view={view} />
      <p className={right}>{view.count}{view.noPrice > 0 && <span className="text-fg-muted">, {view.noPrice} no price</span>}</p>
      {"share" in hours && (
        <>
          <div aria-hidden="true" className="order-last col-span-full my-1.5 h-1.5 overflow-hidden rounded-full bg-line sm:order-none">
            <div className="h-full" style={{ width: hours.share + "%", background: DATA_COLOR.result }} />
          </div>
          <p>{hours.share}% booked</p>
        </>
      )}
      <p className={cx("text-fg-muted", "share" in hours ? right : "col-span-full")}>{"share" in hours ? `${hours.booked} booked, ${hours.open} open` : hours.note}</p>
      {view.currency === null && <p className="col-span-full text-fg-muted">Payment currency not set</p>}
    </div>
  );
}

export function AheadBars({ days, openDay, onDay, small = false }: { days: readonly AheadDayView[]; openDay?: string; onDay?: (date: string | null) => void; small?: boolean }) {
  return (
    <ul aria-label="By day" className="flex min-w-0 gap-0.5 sm:gap-1.5">
      {days.map((d) => (
        <li key={d.date} className="flex min-w-0 flex-1">
          <DayColumn day={d} small={small} open={openDay === d.date} onPress={onDay && d.state === "booked" ? () => onDay(openDay === d.date ? null : d.date) : undefined} />
        </li>
      ))}
    </ul>
  );
}

function DayColumn({ day, small, open, onPress }: { day: AheadDayView; small: boolean; open: boolean; onPress?: () => void }) {
  const words = `${day.label}: ${day.count}${day.amount ? `, ${day.amount}` : ""}`;
  const box = "grid w-full min-w-0 grid-rows-[16px_minmax(0,1fr)_18px] rounded-md text-center text-[11px]/4 tabular-nums";
  const inside = (
    <>
      <span className={cx("truncate", day.state !== "booked" && "text-fg-muted")}>{day.above}</span>
      <span className={cx("flex items-end justify-center border-b border-line-strong", small ? "h-[34px]" : "h-[72px] sm:h-auto sm:min-h-20")}>
        {day.state === "booked" && <span className={cx("block w-[62%] max-w-11 rounded-xs", CHART_MARK)} style={{ height: `${Math.round(day.height * 100)}%`, minHeight: 3, background: scheduledFill(DATA_COLOR.result) }} />}
      </span>
      <span className={cx("whitespace-nowrap leading-[18px]", open ? "font-medium text-fg" : "text-fg-muted")}>{day.weekday} {day.dayOfMonth}</span>
    </>
  );
  if (!onPress) return <div role="img" aria-label={words} className={box}>{inside}</div>;
  return (
    <button
      type="button"
      aria-label={words}
      aria-expanded={open}
      aria-controls={open ? "ahead-" + day.date : undefined}
      onClick={onPress}
      className={cx(box, FOCUS_RING, UI_TRANSITION, "cursor-pointer hover:bg-surface-sunken active:bg-line", open && "bg-surface-sunken")}
    >
      {inside}
    </button>
  );
}

function DayVisits({ day, visitHref }: { day: AheadDayView; visitHref: AheadCardProps["visitHref"] }) {
  return (
    <div id={"ahead-" + day.date} role="region" aria-label={day.label} className="border-t border-line pt-3 text-[13px]/[19px]">
      <p><span className="font-medium">{day.short}</span> <span className="ml-1 text-fg-muted">{day.count}, {day.amount}</span></p>
      <ul>
        {day.visits.map((v) => (
          <li key={v.id} className="flex flex-wrap items-center gap-x-3 border-t border-line first:border-t-0">
            <PendingContainerLink href={visitHref(v.id, day.date)} pendingLabel="Opening appointment…" className={cx("relative flex min-h-[44px] min-w-0 flex-1 items-center gap-3 py-1", FOCUS_RING, UI_TRANSITION, "hover:bg-surface-sunken")}>
              <span className="w-[66px] shrink-0 whitespace-nowrap tabular-nums">{v.time}</span>
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <span className="block underline decoration-line-strong underline-offset-2">{v.client}</span>
                <span className="block text-xs text-fg-muted">{v.detail}</span>
              </span>
            </PendingContainerLink>
            <span className="flex min-h-[44px] shrink-0 items-center tabular-nums">{v.amount}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
