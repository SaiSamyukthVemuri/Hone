import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Explain } from "@/components/ui/explain";
import { ErrorState } from "@/components/ui/feedback-state";
import { MetricTile, MetricTileSkeleton } from "@/components/ui/metric-tile";
import type { DataTone } from "@/components/ui/data-tone";
import { Panel } from "@/components/ui/panel";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import type { StatusTone } from "@/components/ui/status-pill";
import { STATUS_TONE } from "@/components/ui/status-tone";
import { formatLocalDateLabel } from "@/lib/booking/tz";
import { dashboardRebookCalendarHref } from "@/lib/calendar/dashboard-rebook";
import { FOLLOW_UP_BASIS, REASON_LABEL, reasonLine } from "@/lib/retention/follow-up-copy";
import { FOLLOW_UP_REASONS, type FollowUpReason, type FollowUpRow, type Hidden } from "@/lib/retention/follow-up-model";
import { FOLLOW_UP_PATH, followUpHref, pageOf, type FollowUpParams, type FollowUpShow } from "@/lib/retention/follow-up-page";
import type { FollowUpRead, FollowUpView } from "@/lib/retention/follow-up-read";

import { FollowUpList, type FollowUpItem } from "./follow-up-list";

const TILE_TONE: Record<FollowUpReason, DataTone> = { overdue: "negative", no_next_visit: "attention", cancelled: "attention", consultation: "result" };
const PILL_TONE: Record<FollowUpRow["reason"], StatusTone> = {
  overdue: STATUS_TONE.overdue,
  no_next_visit: STATUS_TONE.needs_action,
  cancelled: STATUS_TONE.needs_action,
  consultation: STATUS_TONE.information,
  paused: STATUS_TONE.off,
  finished: STATUS_TONE.done,
};

export function CapacityViews({ current }: { current: "capacity" | "follow-up" }) {
  return (
    <SegmentedControl
      kind="links"
      label="Practice capacity view"
      current={current}
      items={[{ key: "capacity", label: "Capacity", href: FOLLOW_UP_PATH }, { key: "follow-up", label: "Follow up", href: followUpHref() }]}
    />
  );
}

export function FollowUpHeader() {
  return (
    <header>
      <h1 className="text-xl font-semibold">Follow up</h1>
      <p className="mt-1 text-sm text-fg-muted">Clients with nothing booked, and why. Hone does not message anyone from here.</p>
    </header>
  );
}

const TILES = "grid grid-cols-2 gap-3 lg:grid-cols-4";

export function FollowUpSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true">
      <p role="status" className="sr-only">Loading clients to follow up…</p>
      <div className={TILES}>
        {FOLLOW_UP_REASONS.map((r) => <MetricTileSkeleton key={r} size="compact" label={REASON_LABEL[r]} tone={TILE_TONE[r]} foot="none" />)}
      </div>
      <Panel title="To follow up">
        {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12 w-full" />)}
      </Panel>
    </div>
  );
}

function toItem(row: FollowUpRow & { hidden?: Hidden }, view: FollowUpView): FollowUpItem {
  const back = row.hidden ? (row.hidden.until === null ? " Hidden until they visit or cancel again." : ` Back on ${formatLocalDateLabel(row.hidden.until)}.`) : "";
  return {
    clientId: row.clientId,
    name: row.name,
    label: REASON_LABEL[row.reason],
    tone: PILL_TONE[row.reason],
    line: reasonLine(row, view.todayLocal) + back,
    rebookHref: row.sourceAppointmentId === null || row.reason === "paused" || row.reason === "finished" ? null : dashboardRebookCalendarHref(row.sourceAppointmentId, view.todayLocal),
    stamp: row.stamp,
  };
}

const EMPTY: Record<FollowUpShow, { title: string; description: string }> = {
  all: { title: "No one to follow up", description: "Clients appear here when they have no next visit, are overdue, or cancel without rebooking." },
  overdue: { title: "No one is overdue", description: "No one is well past their usual gap between visits." },
  no_next_visit: { title: "No one here", description: "No other client is without a next visit." },
  cancelled: { title: "No open cancellations", description: "Everyone who cancelled has rebooked or visited since." },
  consultation: { title: "No open consultations", description: "Everyone seen for a consultation has booked treatment, or has been seen since." },
  paused: { title: "No paused clients", description: "Pause a client from their Edit page. They are never prompted for here." },
  finished: { title: "No finished clients", description: "A client appears here when all their treatment plans are closed." },
  hidden: { title: "Nothing hidden", description: "Clients you put off or dismiss are kept here." },
};

const TITLE: Record<FollowUpShow, string> = { all: "To follow up", ...REASON_LABEL, hidden: "Hidden" };

export function FollowUpScreen({ read, params }: { read: FollowUpRead; params: FollowUpParams }) {
  if (read.access === "refused") return <p className="text-sm text-fg-muted">Only studio owners can see this list.</p>;
  if (!read.ok) {
    return read.reason === "too_many_appointments" ? (
      <ErrorState title="This studio has more appointments than this list can check" description="Nothing is shown, because part of the list would be wrong." />
    ) : (
      <ErrorState title="Could not load clients to follow up" description="Nothing has changed." retry={{ href: followUpHref(params.show, params.page) }} />
    );
  }
  const { view } = read;
  const hidingOn = view.hiding === "on";
  const show = (params.show === "paused" && view.paused === null) || (params.show === "hidden" && !hidingOn) ? "all" : params.show;
  const rows: ReadonlyArray<FollowUpRow & { hidden?: Hidden }> =
    show === "all" ? view.followUp : show === "paused" ? (view.paused ?? []) : show === "finished" ? view.finished : show === "hidden" ? view.hidden : view.followUp.filter((r) => r.reason === show);
  const list = pageOf(rows, params.page);
  const isReason = (FOLLOW_UP_REASONS as readonly string[]).includes(show);
  const segments: Array<{ key: "all" | "paused" | "finished" | "hidden"; label: string; count: number }> = [
    { key: "all", label: "To follow up", count: view.followUp.length },
    ...(view.paused ? [{ key: "paused" as const, label: "Paused", count: view.paused.length }] : []),
    { key: "finished", label: "Finished", count: view.finished.length },
    ...(hidingOn ? [{ key: "hidden" as const, label: "Hidden", count: view.hidden.length }] : []),
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className={TILES}>
        {FOLLOW_UP_REASONS.map((r) => (
          <MetricTile key={r} size="compact" label={REASON_LABEL[r]} tone={TILE_TONE[r]} value={String(view.followUp.filter((x) => x.reason === r).length)} href={followUpHref(r)} data-testid={`follow-up-tile-${r}`} />
        ))}
      </div>
      <SegmentedControl
        kind="links"
        as="group"
        currentIs="true"
        label="Which clients"
        className="self-start"
        current={isReason ? "all" : (show as "all" | "paused" | "finished" | "hidden")}
        items={segments.map((s) => ({ key: s.key, label: `${s.label} ${s.count}`, href: followUpHref(s.key) }))}
      />
      {view.hiding === "unavailable" ? (
        <p role="status" className="text-sm text-fg">Could not read who you have hidden, so everyone is shown. Reload to try again.</p>
      ) : null}
      {view.hiddenCapped ? <p role="status" className="text-sm text-fg">You have hidden more than Hone can keep track of, so some older ones show again.</p> : null}
      <Panel
        title={`${TITLE[show]} (${rows.length})`}
        aside={isReason ? <PendingLink href={followUpHref()} className="inline-flex min-h-11 items-center underline pointer-fine:min-h-0">Show all</PendingLink> : undefined}
      >
        <FollowUpList key={show} items={list.rows.map((r) => toItem(r, view))} mode={show === "hidden" ? "hidden" : show === "paused" || show === "finished" || !hidingOn ? "view" : "act"} />
        {rows.length === 0 ? <EmptyState inset {...EMPTY[show]} /> : null}
        {list.pageCount > 1 ? (
          <nav aria-label="Pages" className="flex items-center gap-3 text-sm text-fg-muted">
            {list.page > 1 ? <PendingLink rel="prev" href={followUpHref(show, list.page - 1)} className={buttonClasses({ size: "sm" })}>Previous</PendingLink> : null}
            <span>Page {list.page} of {list.pageCount}</span>
            {list.page < list.pageCount ? <PendingLink rel="next" href={followUpHref(show, list.page + 1)} className={buttonClasses({ size: "sm" })}>Next</PendingLink> : null}
          </nav>
        ) : null}
        <Explain summary="How is this list made?">
          <ul className="flex list-disc flex-col gap-1 pl-4">
            {FOLLOW_UP_BASIS.map((line) => <li key={line}>{line}</li>)}
            {hidingOn ? <li>Later and Dismiss only change your own list. The client is not told.</li> : null}
          </ul>
        </Explain>
      </Panel>
    </div>
  );
}
