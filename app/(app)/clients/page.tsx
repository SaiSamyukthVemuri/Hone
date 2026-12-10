import { directoryHref } from "@/lib/clients/directory-query";
import { notFound, redirect } from "next/navigation";
import { PendingLink } from "@/components/pending-link";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { loadStudioLegacyGraceRoster, readGraceClientRows, type GraceClientRow } from "@/lib/sms/legacy-grace-roster";
import { LegacyGraceNotice } from "@/components/sms-legacy-grace";
import { createClient } from "@/lib/supabase/server";
import { startPerfSpan, timed } from "@/lib/observability/perf-timing";
import {
  CLIENT_LIST_VIEWS,
  clientListViewHref,
  parseClientListView,
  type ClientListView,
} from "@/lib/clients/list-view";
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
  const graceRoster = archived
    ? null
    : await loadStudioLegacyGraceRoster(studio, () =>
        readGraceClientRows((from, to) =>
          supabase
            .from("clients")
            .select("id, name, preferred_name, phone, sms_consent_at, sms_opt_out_source, sms_opted_out_at, archived_at")
            .eq("studio_id", studio.id)
            .is("archived_at", null)
            .not("sms_consent_at", "is", null)
            .order("id", { ascending: true })
            .range(from, to)
            .then(({ data, error }) => ({ data: (data ?? null) as GraceClientRow[] | null, error })),
        ),
      );
  const domain = startPerfSpan("clients.domain");
  const nowIso = new Date().toISOString();

  const needAllNext = !archived && (query.sort === "next" || query.filters.includes("no_upcoming"));
  const needAllIntake = !archived && query.filters.includes("intake_review");
  const needAllLastVisit = !archived && (query.sort === "lastvisit" || query.lastVisit !== "any");
  const clock = { nowIso, timeZone: studio.timezone };
  const none = <T,>() => Promise.resolve(new Map<string, T>());

  const [source, wholeNext, wholeIntake, wholeLastVisits] = await Promise.all([
    readDirectoryClients(db, studio.id, archived),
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
          {archived && (
            <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
              Archived clients are hidden from active lists and booking pickers. Historical records are preserved.
            </p>
          )}
        </div>
        <PendingLink
          href="/clients/new"
          className="inline-flex min-h-11 items-center rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
        >
          + Add client
        </PendingLink>
      </div>

      <LegacyGraceNotice roster={graceRoster} timeZone={studio.timezone || "UTC"} requestConsentHref={(id) => `/clients/${id}?tab=messages#text-consent`} />

      <ViewTabs current={view} />

      <DirectoryControls state={state} />

      {clientParam && !selected && (
        <p role="status" className="text-sm text-neutral-500">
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

function ViewTabs({ current }: { current: View }) {
  const tabs = CLIENT_LIST_VIEWS.map((v) => ({
    ...v,
    href: clientListViewHref(v.value),
  }));
  return (
    <nav
      aria-label="Client list view"
      className="flex gap-5 border-b border-neutral-200 text-sm dark:border-neutral-800"
    >
      {tabs.map((tab) => {
        const active = tab.value === current;
        return (
          <PendingLink
            key={tab.value}
            href={tab.href}
            pendingLabel="Loading clients…"
            aria-current={active ? "page" : undefined}
            className={
              active
                ? "inline-flex min-h-11 items-center border-b-2 border-current font-semibold text-neutral-900 dark:text-neutral-100"
                : "inline-flex min-h-11 items-center border-b-2 border-transparent text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100"
            }
          >
            {tab.label}
          </PendingLink>
        );
      })}
    </nav>
  );
}
