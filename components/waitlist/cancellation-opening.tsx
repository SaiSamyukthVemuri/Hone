import type { ReactNode } from "react";

import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { DataDot } from "@/components/ui/data-dot";
import type { DataTone } from "@/components/ui/data-tone";
import { ErrorState } from "@/components/ui/feedback-state";
import { Panel } from "@/components/ui/panel";
import { Skeleton } from "@/components/ui/skeleton";
import { formatTimeForStudio, localDayOfWeek, localWeekdayDate, type TimeFormat } from "@/lib/booking/tz";
import { formatMinutes } from "@/lib/sessions/treatment-time-summary";
import { freedMinutes, type CancellationOpening, type FreedTime, type NoTimeReason, type NotFitReason, type PersonRef } from "@/lib/waitlist/cancellation-opening";
import { WAITLIST_PATH } from "@/lib/waitlist/paths";

export type StudioClock = { timeZone: string; format: TimeFormat };

const NAMES_IN_PANEL = 3;

export const openingHref = (appointmentId: string) => `${WAITLIST_PATH}/opening/${appointmentId}`;

export const NO_TIME_COPY: Record<NoTimeReason, string> = {
  no_service: "There is no active consultation service to offer.",
  too_short: "The freed time is shorter than a consultation.",
  beyond_range: "New clients cannot book this far ahead yet.",
  not_offered: "This time is free, but online booking does not offer a start here. You can book it from the calendar.",
  taken_or_closed: "No consultation can start in this time. It may be booked again, too close to another booking, blocked or outside opening hours.",
};

export const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

const ENDED_AND_LIVE: ReadonlyArray<Omit<ReasonRow, "key" | "people"> & { key: "ranOut" | "used" | "invited" }> = [
  { key: "ranOut", tone: "attention", label: "Invitation ran out", help: "Return them to the waitlist to invite them again.", onWaitlist: true },
  { key: "used", tone: "attention", label: "Invitation used, no booking recorded", onWaitlist: true },
  { key: "invited", tone: "result", label: "Already invited" },
];

function reasonLabel(reason: NotFitReason, opening: CancellationOpening, clock: StudioClock): string {
  switch (reason) {
    case "day_not_preferred": {
      const day = localDayOfWeek(new Date(opening.service?.starts[0]?.start ?? opening.freed.startsAt), clock.timeZone);
      return day === 0 || day === 6 ? "Weekdays only" : "Weekends only";
    }
    case "needs_review":
      return "Response waiting for your review";
    case "no_time":
      return "No consultation time to offer";
  }
}

export function freedTimeText(freed: FreedTime, clock: StudioClock): string {
  const time = (iso: string) => formatTimeForStudio(new Date(iso), clock.timeZone, clock.format);
  return [`${time(freed.startsAt)} to ${time(freed.endsAt)}`, formatMinutes(freedMinutes(freed)), freed.practitionerName].filter(Boolean).join(" · ");
}

export function names(list: readonly PersonRef[], shown: number): string {
  const first = list.slice(0, shown).map((p) => p.name).join(", ");
  return list.length > shown ? `${first} and ${list.length - shown} more` : first;
}

export const invitedPersonHref = (entryId?: string) => `${WAITLIST_PATH}?section=invited${entryId ? `#entry-${entryId}` : ""}`;

export type ReasonRow = { key: string; tone: DataTone; label: string; people: PersonRef[]; help?: string; onWaitlist?: true };

export function reasonRows(opening: CancellationOpening, clock: StudioClock): ReasonRow[] {
  return [
    ...opening.notFit.map(({ reason, people: list }) => ({
      key: reason,
      tone: reason === "needs_review" ? ("attention" as const) : ("neutral" as const),
      label: reasonLabel(reason, opening, clock),
      people: list,
    })),
    ...ENDED_AND_LIVE.flatMap(({ key, ...row }) => (opening[key].length > 0 ? [{ key, ...row, people: opening[key] }] : [])),
  ];
}

export function CalendarDayLink({ opening }: { opening: CancellationOpening }): ReactNode {
  return (
    <PendingLink href={`/calendar?view=day&day=${opening.date}`} prefetch={false} className={buttonClasses({ size: "sm" })} pendingLabel="Opening calendar…">
      Open this day
    </PendingLink>
  );
}

export function OpeningCounts({ opening: { waiting, fits } }: { opening: CancellationOpening }) {
  const facts = [
    { label: "Waiting", value: waiting },
    { label: "Fit this time", value: fits.length },
    { label: "Do not fit", value: waiting - fits.length },
  ];
  return (
    <dl data-testid="opening-counts" className="grid grid-cols-3 gap-3 border-y border-line py-3">
      {facts.map((f) => (
        <div key={f.label} className="flex flex-col-reverse">
          <dt className="text-xs text-fg-muted">{f.label}</dt>
          <dd className="text-xl font-semibold tabular-nums tracking-tight">{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function CancellationOpeningPanel({ opening, clock }: { opening: CancellationOpening; clock: StudioClock }) {
  const { fits, waiting, noTime } = opening;
  const rows = noTime ? reasonRows({ ...opening, notFit: [] }, clock) : reasonRows(opening, clock);
  return (
    <Panel title="Time freed up" aside={localWeekdayDate(new Date(opening.freed.startsAt), clock.timeZone)}>
      <p data-testid="opening-time" className="text-base font-semibold tabular-nums">{freedTimeText(opening.freed, clock)}</p>
      {waiting === 0 && rows.length === 0 ? (
        <p data-testid="opening-empty" className="text-sm text-fg-muted">No one is on the new-client waitlist.</p>
      ) : (
        <>
          <OpeningCounts opening={opening} />
          {fits.length > 0 && (
            <p className="flex items-baseline gap-2 text-sm">
              <DataDot tone="positive" />
              <span className="min-w-0 break-words"><span className="font-medium">First in line:</span> {names(fits, NAMES_IN_PANEL)}</span>
            </p>
          )}
          {noTime && <p data-testid="opening-no-time" className="text-sm">{NO_TIME_COPY[noTime]}</p>}
          {rows.length > 0 && (
            <ul data-testid="opening-reasons" className="flex flex-col gap-1.5 text-sm">
              {rows.map((r) => (
                <li key={r.key} className="flex items-baseline gap-2">
                  <DataDot tone={r.tone} />
                  <span className="min-w-0">
                    {r.label}: {people(r.people.length)}{r.help ? `. ${r.help}` : null}
                    {r.onWaitlist && (
                      <PendingLink href={invitedPersonHref(r.people.length === 1 ? r.people[0]?.entryId : undefined)} prefetch={false} className="flex min-h-11 w-fit items-center underline">
                        Open on the waitlist<span className="sr-only">: {r.label}</span>
                      </PendingLink>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {fits.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <PendingLink href={openingHref(opening.freed.appointmentId)} prefetch={false} data-testid="opening-review" className={buttonClasses({ variant: "primary" })} pendingLabel="Opening matches…">
                Review and invite
              </PendingLink>
              <span className="text-xs text-fg-muted">Nothing is sent until you choose who to invite.</span>
            </div>
          )}
        </>
      )}
      <div data-testid="opening-returning" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line pt-3">
        <p className="text-sm text-fg-muted">Returning clients are booked from the calendar.</p>
        <CalendarDayLink opening={opening} />
      </div>
    </Panel>
  );
}

export function CancellationOpeningPanelSkeleton() {
  return (
    <Panel title="Time freed up">
      <div role="status" className="flex flex-col gap-3">
        <span className="sr-only">Checking the waitlist…</span>
        <Skeleton className="h-6 w-64 max-w-full" />
        <div className="grid grid-cols-3 gap-3 border-y border-line py-3">
          {[0, 1, 2].map((i) => <Skeleton key={i} className="h-11 w-16" />)}
        </div>
        <Skeleton className="h-5 w-56 max-w-full" />
        <Skeleton className="h-11 w-40" />
      </div>
    </Panel>
  );
}

export function CancellationOpeningUnavailable({ freed, clock, retryHref }: { freed: FreedTime; clock: StudioClock; retryHref: string }) {
  return (
    <Panel title="Time freed up" aside={localWeekdayDate(new Date(freed.startsAt), clock.timeZone)}>
      <p className="text-base font-semibold tabular-nums">{freedTimeText(freed, clock)}</p>
      <ErrorState title="The waitlist could not be checked." retry={{ href: retryHref }} />
    </Panel>
  );
}
