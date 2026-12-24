import { directoryHref } from "@/lib/clients/directory-query";
import { notFound, redirect } from "next/navigation";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { NAV_ROW_FOCUS, cx, tabIndicatorClass } from "@/components/ui/control-base";
import { DUPLICATES_PATH } from "@/lib/clients/duplicate-review";
import { followUpHref } from "@/lib/retention/follow-up-page";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { startPerfSpan, timed } from "@/lib/observability/perf-timing";
import {
  CLIENT_LIST_VIEWS,
  clientListViewHref,
  parseClientListView,
  type ClientListView,
} from "@/lib/clients/list-view";
import { CLIENT_STATUS_LABEL } from "@/lib/clients/status";
import { isStaffRole, projectStaffRow } from "@/lib/clients/directory-rules";
import {
  buildDirectoryRows,
  parseDirectoryParams,
  queryDirectory,
  type DirectoryAggregates,
} from "@/lib/clients/directory-query";
import {
  readCurrentIntake,
  readDirectoryClients,
  readDirectoryCount,
  type DirectoryCountSupabase,
  readNextAppointments,
  type DirectorySupabase,
} from "@/lib/clients/directory-read";
import { readAllLastVisits, readLastVisits, type LastVisitSupabase } from "@/lib/clients/last-visit";
import { DirectoryControls } from "./DirectoryControls";
import {
  ClientOverview,
  DirectoryResults,
  lastVisitCell,
  type DirectoryState,
} from "./ClientsDirectory";

type View = ClientListView;

export default async function ClientsPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = (await searchParams) ?? {};
  const view = parseClientListView(params.view);
  const archived = view === "archived";
  const query = parseDirectoryParams(params, view);

  const { practitioner, studio } = await timed("clients.identity", () =>
    requirePractitionerWithStudio(),
  );
  if (!isStaffRole(practitioner.role)) notFound();

  if (params.group !== undefined) {
    redirect(directoryHref({ view, q: query.q, filters: query.filters, sort: query.sort, lastVisit: query.lastVisit }));
  }
  const supabase = await createClient();
  const db = supabase as unknown as DirectorySupabase;
  const domain = startPerfSpan("clients.domain");
  const nowIso = new Date().toISOString();

  const needAllNext = !archived && (query.sort === "next" || query.filters.includes("no_upcoming"));
  const needAllIntake = !archived && query.filters.includes("intake_review");
  const needAllLastVisit = !archived && (query.sort === "lastvisit" || query.lastVisit !== "any");
  const clock = { nowIso, timeZone: studio.timezone };
  const none = <T,>() => Promise.resolve(new Map<string, T>());

  const otherViews = CLIENT_LIST_VIEWS.map((v) => v.value).filter((v) => v !== view);
  const [source, otherViewCounts, wholeNext, wholeIntake, wholeLastVisits] = await Promise.all([
    readDirectoryClients(db, studio.id, view),
    Promise.all(otherViews.map((v) => readDirectoryCount(supabase as unknown as DirectoryCountSupabase, studio.id, v))),
    needAllNext ? readNextAppointments(db, studio.id, nowIso) : none<string>(),
    needAllIntake ? readCurrentIntake(db, studio.id) : none<"in_progress">(),
    needAllLastVisit
      ? readAllLastVisits(supabase as unknown as LastVisitSupabase, studio.id, nowIso)
      : Promise.resolve(null),
  ]);
  const wholeLastVisitMap = wholeLastVisits === null ? undefined : wholeLastVisits.ok ? wholeLastVisits.value : null;
  const identityRows = source.map(projectStaffRow);
  let aggregates: DirectoryAggregates = {
    nextAppointments: wholeNext,
    intake: wholeIntake,
    lastVisits: wholeLastVisitMap,
  };
  let data = queryDirectory(identityRows, aggregates, query, clock);

  const clientParamEarly = Array.isArray(params.client) ? params.client[0] : params.client;
  const selectedInSet = clientParamEarly ? identityRows.some((r) => r.id === clientParamEarly) : false;
  const pageIds = data.rows.map((r) => r.id);
  if (selectedInSet && clientParamEarly && !pageIds.includes(clientParamEarly)) pageIds.push(clientParamEarly);

  const lastVisitsPromise = archived
    ? Promise.resolve(null)
    : wholeLastVisits !== null
      ? Promise.resolve(wholeLastVisits)
      : readLastVisits(supabase as unknown as LastVisitSupabase, studio.id, pageIds, nowIso);
  lastVisitsPromise.catch(() => undefined);
  if (!archived && (!needAllNext || !needAllIntake)) {
    const [pageNext, pageIntake] = await Promise.all([
      needAllNext ? Promise.resolve(wholeNext) : readNextAppointments(db, studio.id, nowIso, pageIds),
      needAllIntake ? Promise.resolve(wholeIntake) : readCurrentIntake(db, studio.id, pageIds),
    ]);
    aggregates = { nextAppointments: pageNext, intake: pageIntake, lastVisits: wholeLastVisitMap };
    data = queryDirectory(identityRows, aggregates, query, clock);
  }

  data = { ...data, directoryEmpty: identityRows.length === 0 };

  const clientParam = Array.isArray(params.client) ? params.client[0] : params.client;
  const selected = clientParam
    ? buildDirectoryRows(identityRows, aggregates).find((r) => r.id === clientParam) ?? null
    : null;

  const lastVisits = await lastVisitsPromise;
  const lastVisitMap = lastVisits && lastVisits.ok ? lastVisits.value : null;
  domain.end();

  const state: DirectoryState = {
    view,
    q: query.q,
    filters: query.filters,
    sort: query.sort,
    lastVisit: query.lastVisit,
    page: data.page,
  };

  const onThisPage = selected !== null && data.rows.some((r) => r.id === selected.id);
  const overview = selected ? (
    <ClientOverview
      state={state}
      row={selected}
      lastVisit={lastVisitCell(lastVisitMap, selected.id, studio.timezone)}
      page={data.page}
      timeZone={studio.timezone}
    />
  ) : null;

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Clients</h1>
          <p className="mt-1 text-sm text-fg-muted">
            {archived
              ? "Archived clients are hidden from active lists and booking pickers. Historical records are preserved."
              : view === "paused"
                ? "Clients taking a break. They can still book, and they stay off the rebooking list until resumed."
                : "Find a client and get back to their treatment history."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {practitioner.role === "owner" && (
            <>
              <PendingLink href={DUPLICATES_PATH} className={buttonClasses({ variant: "quiet" })}>
                Possible duplicates
              </PendingLink>
              <PendingLink href={followUpHref()} className={buttonClasses()}>
                Follow up
              </PendingLink>
            </>
          )}
          <PendingLink href="/clients/new" className={buttonClasses({ variant: "primary" })}>
            + Add client
          </PendingLink>
        </div>
      </div>

      <ViewTabs current={view} counts={{ [view]: identityRows.length, ...Object.fromEntries(otherViews.map((v, i) => [v, otherViewCounts[i]])) }} />

      <DirectoryControls state={state} />

      {clientParam && !selected && (
        <p role="status" className="text-sm text-fg-muted">
          That client isn&apos;t in this list.
        </p>
      )}
      {selected && !onThisPage && overview}

      <DirectoryResults
        state={state}
        data={data}
        lastVisits={lastVisitMap}
        selectedId={selected?.id ?? null}
        overview={onThisPage ? overview : null}
        timeZone={studio.timezone}
      />
    </div>
  );
}

function ViewTabs({ current, counts }: { current: View; counts: Partial<Record<View, number | null>> }) {
  const tabs = CLIENT_LIST_VIEWS.map((v) => ({
    ...v,
    href: clientListViewHref(v.value),
  }));
  return (
    <nav
      aria-label="Client list view"
      className="flex gap-5 border-b border-line text-sm"
    >
      {tabs.map((tab) => {
        const active = tab.value === current;
        return (
          <PendingLink
            key={tab.value}
            href={tab.href}
            pendingLabel="Loading clients…"
            aria-current={active ? "page" : undefined}
            className={cx("inline-flex min-h-11 items-center font-medium", NAV_ROW_FOCUS, active ? "text-fg" : "text-fg-muted hover:text-fg")}
          >
            <span aria-hidden="true" className={cx("absolute inset-x-0 bottom-0 h-0.5", tabIndicatorClass(active))} />
            {CLIENT_STATUS_LABEL[tab.value]}
            <span className="ml-1 max-sm:sr-only"> clients</span>
            {typeof counts[tab.value] === "number" && (
              <span data-testid={`directory-count-${tab.value}`} className="ml-2 rounded-full bg-status-neutral-surface px-1.5 py-px text-[11px] font-medium tabular-nums text-status-neutral-fg">
                {counts[tab.value]}
              </span>
            )}
          </PendingLink>
        );
      })}
    </nav>
  );
}
