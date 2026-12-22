import type { ReactNode } from "react";

import { CheckoutButton } from "@/components/checkout-button";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { DISCLOSURE_CHEVRON, DISCLOSURE_ROW_FEEDBACK, TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";
import { DataDot } from "@/components/ui/data-dot";
import type { DataTone } from "@/components/ui/data-tone";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState, SuccessState } from "@/components/ui/feedback-state";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { SuccessCheck } from "@/components/ui/success-check";
import { formatTimeForStudio, type TimeFormat } from "@/lib/booking/tz";
import { DAY_CHECKS, listWords, type CloseoutGroup, type CloseoutItem, type CloseoutVisit, type EndOfDayView } from "@/lib/closeout/end-of-day-model";

export type EndOfDayScreenProps = {
  view: EndOfDayView;
  timezone: string;
  timeFormat: TimeFormat;
  isOwner: boolean;
  showPractitioner: boolean;
  isToday: boolean;
  retryHref: string;
  olderHref: string;
};

const GROUP_TONE: Record<CloseoutGroup, DataTone> = { todo: "attention", waiting: "comparison", follow_up: "neutral" };
const GROUP_WORD: Record<CloseoutGroup, string> = { todo: "To do", waiting: "Waiting", follow_up: "Optional" };

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

function ItemAction({ item, clientName }: { item: CloseoutItem; clientName: string }) {
  const className = buttonClasses({ size: "sm", variant: item.group === "follow_up" ? "quiet" : "secondary", className: "shrink-0" });
  if (item.action.type === "checkout") {
    return <CheckoutButton appointmentId={item.action.appointmentId} status="completed" label={item.action.label} className={className} />;
  }
  return (
    <PendingLink href={item.action.href} prefetch={false} className={className} pendingLabel="Opening…">
      {item.action.label}
      <span className="sr-only"> for {clientName}</span>
    </PendingLink>
  );
}

function ItemRow({ item, clientName }: { item: CloseoutItem; clientName: string }) {
  return (
    <li data-closeout-kind={item.kind} className="flex items-center justify-between gap-3 py-2">
      <span className="flex min-w-0 items-start gap-2">
        <DataDot tone={GROUP_TONE[item.group]} className="mt-1.5" />
        <span className="min-w-0">
          <span className="sr-only">{GROUP_WORD[item.group]}: </span>
          <span className={cx("block text-sm", item.group === "todo" ? "font-medium text-fg" : "text-fg")}>{item.label}</span>
          <span className="block text-xs text-fg-muted">{item.detail}</span>
        </span>
      </span>
      <ItemAction item={item} clientName={clientName} />
    </li>
  );
}

function VisitCard({ entry, screen }: { entry: CloseoutVisit; screen: EndOfDayScreenProps }) {
  const { visit, items, paymentUntracked } = entry;
  const about = [visit.service?.name ?? (visit.appointmentId ? null : "No booking"), screen.showPractitioner ? visit.practitioner?.name : null, visit.status === "no_show" ? "No-show" : null].filter(Boolean).join(" · ");
  return (
    <li data-testid="closeout-visit" className="rounded-xl border border-line bg-surface px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 pointer-fine:gap-y-0.5">
        <span className="text-sm tabular-nums text-fg-muted">{formatTimeForStudio(new Date(visit.startsAt), screen.timezone, screen.timeFormat)}</span>
        <h3 className="min-w-0 text-sm font-semibold">
          <PendingLink href={`/clients/${visit.client.id}`} prefetch={false} className={cx("inline-flex min-h-[44px] items-center pointer-fine:min-h-0", TEXT_LINK_FEEDBACK)}>{visit.client.displayName}</PendingLink>
        </h3>
        {about ? <span className="text-xs text-fg-muted">{about}</span> : null}
      </div>
      {items.length > 0 ? (
        <ul className="mt-1 divide-y divide-line">
          {items.map((i) => <ItemRow key={i.key} item={i} clientName={visit.client.displayName} />)}
        </ul>
      ) : paymentUntracked ? null : screen.view.unchecked.length > 0 ? (
        <p className="mt-1 text-xs text-fg-muted">Nothing else found</p>
      ) : (
        <p className="mt-1 flex items-center gap-1.5 text-xs text-fg-muted"><SuccessCheck still /> Nothing left</p>
      )}
      {paymentUntracked ? <p className="mt-1 text-xs text-fg-muted">Payment is not tracked for a visit with no booking.</p> : null}
    </li>
  );
}

function VisitSection({ title, note, entries, screen, testId }: { title: string; note?: string; entries: CloseoutVisit[]; screen: EndOfDayScreenProps; testId: string }) {
  if (entries.length === 0) return null;
  return (
    <section aria-label={title} data-testid={testId} className="flex flex-col gap-3">
      <div>
        <h2 className="text-base font-semibold">{title} <span className="font-normal tabular-nums text-fg-muted">{entries.length}</span></h2>
        {note ? <p className="text-xs text-fg-muted">{note}</p> : null}
      </div>
      <ul className="flex flex-col gap-3">
        {entries.map((e) => <VisitCard key={e.key} entry={e} screen={screen} />)}
      </ul>
    </section>
  );
}

function FinishedSection({ entries, screen }: { entries: CloseoutVisit[]; screen: EndOfDayScreenProps }) {
  if (entries.length === 0) return null;
  const optional = entries.filter((e) => e.items.length > 0).length;
  return (
    <details data-testid="closeout-finished" className="group rounded-xl border border-line bg-surface">
      <summary className={cx("flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-3 text-sm [&::-webkit-details-marker]:hidden", DISCLOSURE_ROW_FEEDBACK)}>
        <span>
          <span className="font-semibold">Finished</span> <span className="tabular-nums text-fg-muted">{entries.length}</span>
          {optional > 0 ? <span className="block text-xs text-fg-muted">{optional === 1 ? "1 has an optional follow up" : `${optional} have an optional follow up`}</span> : null}
        </span>
        <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={cx("size-4 shrink-0 text-fg-muted", DISCLOSURE_CHEVRON)}>
          <path d="m4 6 4 4 4-4" />
        </svg>
      </summary>
      <ul className="flex flex-col gap-3 border-t border-line p-3">
        {entries.map((e) => <VisitCard key={e.key} entry={e} screen={screen} />)}
      </ul>
    </details>
  );
}

function Notes({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-1 text-xs text-fg-muted">{children}</div>;
}

export function EndOfDayScreen(props: EndOfDayScreenProps) {
  const { view, isOwner, isToday } = props;
  const visits = [...view.open, ...view.waiting, ...view.finished];
  const total = visits.length;
  const done = view.finished.length;
  const waiting = view.waiting.length;
  const untracked = visits.filter((v) => v.paymentUntracked).length;
  const missed = listWords(view.unchecked.map((c) => DAY_CHECKS[c]));
  const left = [
    view.todoCount > 0 ? `${plural(view.todoCount, "thing")} to do` : null,
    waiting > 0 ? `${waiting} waiting` : null,
    untracked > 0 ? `${plural(untracked, "payment")} not checked` : null,
    missed ? "not fully checked" : null,
  ].filter(Boolean).join(", ");
  const soFar = isToday && view.upcoming > 0 ? " so far" : "";
  const nothingToFinish = total > 0 && view.open.length === 0 && !missed;
  return (
    <div className="flex flex-col gap-6">
      {missed ? (
        <ErrorState title={`Could not check ${missed}`} description="Something may still be left there. The rest of this list is up to date." retry={{ href: props.retryHref }} />
      ) : null}

      {total === 0 ? (
        <EmptyState
          title={view.upcoming > 0 ? "No visits have ended yet" : "No visits on this day"}
          description={view.upcoming > 0 ? `${plural(view.upcoming, "visit")} still to come. Each one appears here when its time has passed.` : "Visits and charts from this day would be listed here."}
        />
      ) : (
        <section aria-label="Summary" data-testid="closeout-summary" className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-sm font-semibold tabular-nums">{done} of {plural(total, "visit")} done</p>
            <p data-testid="closeout-count" className="text-sm tabular-nums text-fg-muted">{left ? left[0]!.toUpperCase() + left.slice(1) : "Nothing to do"}</p>
          </div>
          <Progress shareBp={(done / total) * 10_000} tone={view.open.length > 0 ? "attention" : left ? "comparison" : "positive"} label="Visits done" />
          {nothingToFinish && left ? (
            <p role="status" className="text-sm">
              Nothing left to finish{soFar}.
              {waiting > 0 ? ` ${plural(waiting, "visit")} ${waiting === 1 ? "is" : "are"} still waiting.` : null}
              {untracked > 0 ? ` Payment was not checked for ${plural(untracked, "visit")} with no booking.` : null}
            </p>
          ) : null}
          {isToday && view.upcoming > 0 ? <p className="text-xs text-fg-muted">{plural(view.upcoming, "visit")} still to come today.</p> : null}
        </section>
      )}

      {nothingToFinish && !left ? <SuccessState mark={<SuccessCheck still />} title={`Everything is done${soFar}`} /> : null}

      <VisitSection title="To finish" entries={view.open} screen={props} testId="closeout-open" />
      <VisitSection title="Waiting" note={isOwner ? "Still needs a form, a payment or a refund to come through." : "Still needs a form from the client."} entries={view.waiting} screen={props} testId="closeout-waiting" />
      <FinishedSection entries={view.finished} screen={props} />

      <Notes>
        {!isOwner ? <p>Payments are not shown here. The studio owner checks those.</p> : null}
        {isOwner && !view.paymentsUsed ? <p>Unpaid visits are not listed, because this studio has not recorded a payment in Hone.</p> : null}
        <PendingLink href={props.olderHref} prefetch={false} className={cx("inline-flex min-h-[44px] w-fit items-center font-medium text-fg underline underline-offset-2 pointer-fine:min-h-6", TEXT_LINK_FEEDBACK)}>See charted visits not marked completed, from every day</PendingLink>
        <p>Anything else left is listed only on its own day.</p>
      </Notes>
    </div>
  );
}

export function EndOfDayUnavailable({ retryHref }: { retryHref: string }) {
  return <ErrorState title="Could not load this day" description="Nothing was changed. This does not mean everything is done." retry={{ href: retryHref }} />;
}

export function EndOfDaySkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true" data-testid="closeout-loading">
      <p role="status" className="sr-only">Checking the day…</p>
      <Skeleton className="h-[76px] w-full" />
      <div className="flex flex-col gap-3">
        <Skeleton className="h-6 w-28" />
        {[0, 1, 2].map((i) => <Skeleton key={i} className="h-28 w-full" />)}
      </div>
    </div>
  );
}
