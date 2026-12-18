import type { ReactNode } from "react";
import Link from "next/link";
import type { ClientListView } from "@/lib/clients/list-view";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { PendingLink } from "@/components/pending-link";
import { UnarchiveRowControl } from "./UnarchiveRowControl";
import { ClientPhone } from "./ClientPhone";
import { OverviewFrame } from "./OverviewFrame";
import { formatStudioDate, formatStudioDateTime } from "@/lib/clients/last-visit";
import { clientAvatarInitials } from "@/lib/clients/profile-avatar";
import type { LastVisitFilter } from "@/lib/clients/last-visit-filter";
import {
  directoryHref,
  overviewRowLinkId,
  type DirectoryFilter,
  type DirectoryPage,
  type DirectoryRow,
  type DirectorySort,
  type IntakeState,
} from "@/lib/clients/directory-query";

type View = ClientListView;

export type DirectoryState = {
  view: View;
  q: string;
  filters: DirectoryFilter[];
  sort: DirectorySort;
  lastVisit: LastVisitFilter;
  page: number;
};

export type LastVisitCell = { kind: "at"; iso: string; label?: string } | { kind: "none" } | { kind: "unavailable" };

const INTAKE_LABEL: Record<IntakeState, string> = {
  not_submitted: "Not submitted",
  awaiting_review: "Awaiting review",
  reviewed: "Reviewed",
  unavailable: "Unavailable",
};

const INTAKE_TONE: Record<IntakeState, string> = {
  not_submitted: "bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300",
  awaiting_review: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  reviewed: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-200",
  unavailable: "bg-neutral-100 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400",
};

function href(state: DirectoryState, over: { page?: number; client?: string } = {}): string {
  return directoryHref({ ...state, ...over });
}

const ACTIVE_COLUMNS = "lg:grid-cols-[minmax(0,2.1fr)_minmax(0,1fr)_minmax(0,1.35fr)_minmax(0,.9fr)_5rem]";
const ARCHIVE_COLUMNS = "lg:grid-cols-[minmax(0,2.1fr)_minmax(0,1fr)_12rem]";

export function DirectoryResults({
  state,
  data,
  lastVisits,
  selectedId,
  overview,
  timeZone,
}: {
  state: DirectoryState;
  data: DirectoryPage;
  lastVisits: ReadonlyMap<string, string> | null;
  selectedId: string | null;
  overview?: ReactNode;
  timeZone?: string;
}) {
  const archived = state.view === "archived";
  const filtered = state.q.length > 0 || state.filters.length > 0 || state.lastVisit !== "any";

  if (data.lastVisitBlocked) {
    return (
      <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-5 py-8 text-center text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
        We couldn&apos;t check visit history just now, so that filter can&apos;t be applied. Remove the filter or try again.
      </div>
    );
  }
  if (data.blockedFilters.length > 0) {
    return (
      <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-5 py-8 text-center text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
        We couldn&apos;t check {data.blockedFilters.includes("intake_review") ? "intake status" : "upcoming appointments"} just now, so that
        filter can&apos;t be applied. Remove the filter or try again.
      </div>
    );
  }
  if (data.directoryEmpty) {
    return (
      <div className="rounded-lg border border-dashed border-neutral-300 bg-neutral-50 px-5 py-10 text-center text-sm text-neutral-500 dark:border-neutral-700 dark:bg-neutral-900">
        {archived ? "No archived clients." : state.view === "paused" ? "No paused clients." : "No clients yet."}
      </div>
    );
  }
  if (data.total === 0) {
    return (
      <div className="rounded-lg border border-dashed border-neutral-300 bg-neutral-50 px-5 py-10 text-center text-sm text-neutral-500 dark:border-neutral-700 dark:bg-neutral-900">
        No clients match.{" "}
        {filtered && (
          <Link href={state.view === "active" ? "/clients" : `/clients?view=${state.view}`} className="underline">
            Clear search and filters
          </Link>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {(data.nextUnavailable || data.intakeUnavailable) && !archived && (
        <p role="status" className="text-xs text-amber-700 dark:text-amber-300">
          Some details couldn&apos;t be loaded and are marked Unavailable.
        </p>
      )}
      {state.sort === "lastvisit" && data.lastVisitUnavailable && (
        <p role="status" className="text-xs text-amber-700 dark:text-amber-300">
          Visit history is unavailable, so the list is sorted by name.
        </p>
      )}
      {data.sortDegraded && (
        <p role="status" className="text-xs text-amber-700 dark:text-amber-300">
          Next appointments are unavailable, so the list is sorted by name.
        </p>
      )}
      <p className="flex items-baseline justify-between gap-3 text-sm" aria-live="polite">
        <strong className="font-semibold">
          {filtered ? `${data.total} ${data.total === 1 ? "match" : "matches"}` : `${data.total} ${data.total === 1 ? "client" : "clients"}`}
        </strong>
        <span className="text-neutral-600 dark:text-neutral-400"><span className="sr-only"> · </span>Showing {data.firstIndex}–{data.lastIndex}</span>
      </p>
      <div className={`hidden gap-4 rounded-t-md border-y border-neutral-200 bg-neutral-50 px-3 py-2.5 text-[11px] font-semibold uppercase tracking-wide text-neutral-500 lg:grid dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-400 ${archived ? ARCHIVE_COLUMNS : ACTIVE_COLUMNS}`} aria-hidden="true">
        <span>Client</span>
        {archived ? <span>Archived on</span> : <><span>Last visit</span><span>Next appointment</span><span>Intake</span></>}
        <span />
      </div>
      <ul className="divide-y divide-neutral-200 border-b border-t border-neutral-200 lg:-mt-3 lg:border-t-0 dark:divide-neutral-800 dark:border-neutral-800">
        {data.rows.map((row) => (
          <DirectoryRowView
            key={row.id}
            row={row}
            state={state}
            lastVisits={lastVisits}
            selected={row.id === selectedId}
            overview={row.id === selectedId ? overview : null}
            timeZone={timeZone}
          />
        ))}
      </ul>
      <Pagination state={state} data={data} />
    </div>
  );
}

function NextCell({ row, timeZone }: { row: DirectoryRow; timeZone?: string }) {
  if (row.next.state === "scheduled") {
    return timeZone ? (
      <time dateTime={row.next.startsAt}>{formatStudioDateTime(row.next.startsAt, timeZone)}</time>
    ) : (
      <FormattedDateTime iso={row.next.startsAt} />
    );
  }
  if (row.next.state === "none") return <span>Not booked</span>;
  return <span className="text-neutral-500">Unavailable</span>;
}

export function LastVisitText({ cell }: { cell: LastVisitCell }) {
  if (cell.kind === "at") {
    return cell.label ? <time dateTime={cell.iso}>{cell.label}</time> : <FormattedDateTime iso={cell.iso} format="date" />;
  }
  if (cell.kind === "none") return <span>No visits</span>;
  return <span className="text-neutral-500">Unavailable</span>;
}

export function lastVisitCell(
  map: ReadonlyMap<string, string> | null,
  id: string,
  timeZone?: string,
): LastVisitCell {
  if (map === null) return { kind: "unavailable" };
  const at = map.get(id);
  if (!at) return { kind: "none" };
  return timeZone ? { kind: "at", iso: at, label: formatStudioDate(at, timeZone) } : { kind: "at", iso: at };
}

function ClientInitials({ name }: { name: string }) {
  return (
    <span
      aria-hidden="true"
      data-testid="client-row-initials"
      className="flex size-9 shrink-0 items-center justify-center rounded-full border border-neutral-200 bg-neutral-100 text-xs font-semibold text-neutral-600 dark:bg-neutral-800 dark:text-neutral-200"
    >
      {clientAvatarInitials(name)}
    </span>
  );
}

function IntakePill({ state }: { state: IntakeState }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${INTAKE_TONE[state]}`}>
      {INTAKE_LABEL[state]}
    </span>
  );
}

function DirectoryRowView({
  row,
  state,
  lastVisits,
  selected,
  overview,
  timeZone,
}: {
  row: DirectoryRow;
  state: DirectoryState;
  lastVisits: ReadonlyMap<string, string> | null;
  selected: boolean;
  overview: ReactNode;
  timeZone?: string;
}) {
  const archived = state.view === "archived";
  const labelled = "text-[11px] font-medium uppercase tracking-wide text-neutral-500 lg:sr-only";
  return (
    <li id={`client-${row.id}`}>
      <div className={`relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-3 py-3 text-sm hover:bg-neutral-50 lg:gap-4 dark:hover:bg-neutral-900 ${archived ? ARCHIVE_COLUMNS : ACTIVE_COLUMNS} ${selected ? "bg-neutral-50 dark:bg-neutral-900" : ""}`}>
        <div className="col-start-1 row-start-1 flex min-w-0 items-center gap-3 lg:col-auto lg:row-auto">
          <ClientInitials name={row.displayName} />
          <div className="min-w-0">
            <PendingLink href={`/clients/${row.id}`} pendingLabel="Opening client…" className="static! break-words font-semibold after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:outline-inset hover:underline">
              {row.displayName}
            </PendingLink>
            {row.pronouns && <div className="text-xs text-neutral-600 dark:text-neutral-400">{row.pronouns}</div>}
            <div className="text-xs text-neutral-500 [overflow-wrap:anywhere] dark:text-neutral-400">
              <span className="sr-only">Contact: </span>
              {row.email && <div>{row.email}</div>}
              {row.phone && <div>{row.phone}</div>}
              {!row.email && !row.phone && "No contact on file"}
            </div>
          </div>
        </div>
        {archived ? (
          <div className="col-span-2 col-start-1 row-start-2 pl-12 text-xs text-neutral-600 lg:col-span-1 lg:col-start-auto lg:row-auto lg:pl-0 lg:text-sm dark:text-neutral-400">
            <span className={labelled}>Archived </span>
            {row.archivedAt && <FormattedDateTime iso={row.archivedAt} />}
          </div>
        ) : (
          <div className="col-span-2 col-start-1 row-start-2 grid grid-cols-2 gap-3 pl-12 lg:contents">
            <div className="min-w-0 text-neutral-700 dark:text-neutral-300">
              <div className={labelled}>Last visit</div>
              <LastVisitText cell={lastVisitCell(lastVisits, row.id, timeZone)} />
            </div>
            <div className="min-w-0 text-neutral-700 dark:text-neutral-300">
              <div className={labelled}>Next appointment</div>
              <NextCell row={row} timeZone={timeZone} />
            </div>
          </div>
        )}
        <div className="relative col-start-2 row-start-1 flex items-center justify-end gap-1 lg:contents">
          {!archived && (
            <div className="lg:flex lg:items-center">
              <span className="sr-only">Intake: </span><IntakePill state={row.intake} />
            </div>
          )}
          <div className="relative flex flex-col items-end lg:flex-row lg:items-center lg:justify-end">
            <PendingLink
              id={overviewRowLinkId(row.id)}
              href={selected ? href(state) : href(state, { client: row.id })}
              scroll={false}
              pendingLabel="Opening details…"
              aria-label={`Details for ${row.displayName}`}
              aria-expanded={selected}
              aria-current={selected ? "true" : undefined}
              className="inline-flex min-h-11 items-center gap-1 rounded px-2 text-xs font-medium text-neutral-600 hover:underline dark:text-neutral-300"
            >
              <span aria-hidden="true" className="text-base">{selected ? "▾" : "›"}</span>
            </PendingLink>
            {archived && <UnarchiveRowControl client={{ id: row.id }} />}
          </div>
        </div>
      </div>
      {overview}
    </li>
  );
}

function pageWindow(page: number, pageCount: number): number[] {
  if (pageCount <= 7) return Array.from({ length: pageCount }, (_, i) => i + 1);
  const first = Math.max(1, Math.min(page - 2, pageCount - 4));
  return Array.from({ length: 5 }, (_, i) => first + i);
}

function Pagination({ state, data }: { state: DirectoryState; data: DirectoryPage }) {
  if (data.pageCount <= 1) return null;
  const step = "inline-flex size-11 items-center justify-center rounded-md text-sm text-neutral-600 hover:bg-neutral-50 dark:text-neutral-300 dark:hover:bg-neutral-900";
  return (
    <nav aria-label="Client list pages" className="flex flex-wrap items-center justify-between gap-3 pt-3 text-sm">
      <span className="text-neutral-500">
        Showing {data.firstIndex}–{data.lastIndex} of {data.total} {data.total === 1 ? "client" : "clients"}
        <span className="sr-only">. </span>
        <span className="sr-only">Page {data.page} of {data.pageCount}</span>
      </span>
      <span className="flex items-center gap-1">
        {data.page > 1 ? (
          <PendingLink href={href(state, { page: data.page - 1 })} pendingLabel="Loading clients…" aria-label="Previous" className={step}>
            <span aria-hidden="true">‹</span>
          </PendingLink>
        ) : (
          <span aria-hidden="true" className={`${step} text-neutral-300 dark:text-neutral-700`}>‹</span>
        )}
        {pageWindow(data.page, data.pageCount).map((n) =>
          n === data.page ? (
            <span key={n} aria-current="page" aria-label={`Page ${n}, current`} className={`${step} border border-neutral-300 font-semibold text-neutral-900 dark:border-neutral-700 dark:text-white`}>
              {n}
            </span>
          ) : (
            <PendingLink key={n} href={href(state, { page: n })} pendingLabel="Loading clients…" aria-label={`Page ${n}`} className={step}>
              {n}
            </PendingLink>
          ),
        )}
        {data.page < data.pageCount ? (
          <PendingLink href={href(state, { page: data.page + 1 })} pendingLabel="Loading clients…" aria-label="Next" className={step}>
            <span aria-hidden="true">›</span>
          </PendingLink>
        ) : (
          <span aria-hidden="true" className={`${step} text-neutral-300 dark:text-neutral-700`}>›</span>
        )}
      </span>
    </nav>
  );
}

export function ClientOverview({
  state,
  row,
  lastVisit,
  page,
  timeZone,
}: {
  state: DirectoryState;
  row: DirectoryRow;
  lastVisit: LastVisitCell;
  page: number;
  timeZone?: string;
}) {
  const archived = state.view === "archived";
  return (
    <OverviewFrame
      clientId={row.id}
      title={row.displayName}
      closeHref={href(state, { page })}
      meta={
        <>
          {row.pronouns && <p className="text-xs text-neutral-500">{row.pronouns}</p>}
        </>
      }
    >
      <dl className="mt-3 grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs text-neutral-500">Email</dt>
          <dd className="[overflow-wrap:anywhere]">{row.email ? <a className="underline" href={`mailto:${row.email}`}>{row.email}</a> : "None on file"}</dd>
        </div>
        <div>
          <dt className="text-xs text-neutral-500">Phone</dt>
          <dd>{row.phone ? <ClientPhone phone={row.phone} /> : "None on file"}</dd>
        </div>
        {!archived && (
          <>
            <div>
              <dt className="text-xs text-neutral-500">Next appointment</dt>
              <dd><NextCell row={row} timeZone={timeZone} /></dd>
            </div>
            <div>
              <dt className="text-xs text-neutral-500">Intake</dt>
              <dd><IntakePill state={row.intake} /></dd>
            </div>
            <div>
              <dt className="text-xs text-neutral-500">Last visit</dt>
              <dd><LastVisitText cell={lastVisit} /></dd>
            </div>
          </>
        )}
      </dl>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <PendingLink href={`/clients/${row.id}`} pendingLabel="Opening client…" className="inline-flex min-h-11 items-center rounded-md bg-neutral-900 px-4 text-sm font-medium text-white hover:bg-neutral-800 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200">
          Open full profile
        </PendingLink>
        {!archived && (
          <PendingLink href={`/clients/${row.id}?book=1`} pendingLabel="Opening booking…" className="inline-flex min-h-11 items-center rounded-md border border-neutral-300 px-4 text-sm font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900">
            Book appointment
          </PendingLink>
        )}
      </div>
      <p className="mt-3 text-[11px] text-neutral-500">Before-today notes and treatment history are on the full profile.</p>
    </OverviewFrame>
  );
}
