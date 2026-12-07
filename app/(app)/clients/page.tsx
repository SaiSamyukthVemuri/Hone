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

// Clients directory. Two views (?view=archived, anything else is active). The URL
// carries the whole state: ?q= search, ?filter= (intake_review, no_upcoming),
// ?sort=, ?page=, ?client= (the open overview). Search, filters, sort, count and
// paging run HERE, on the server, over the whole authorized set
// (lib/clients/directory-query.ts); the browser receives one page of rows, never
// the directory. A constant number of reads, none per row (directory-read.ts,
// last-visit.ts). What is searched and displayed is ONE definition
// (lib/clients/directory-rules.ts). Owner and practitioner only: the app has no
// receptionist surface, and the receptionist rules are unwired, tested code.

// The view decision lives in lib/clients/list-view.ts (HON-14).
type View = ClientListView;

export default async function ClientsPage({
  searchParams,
}: {
  // Next 15 App Router: searchParams is async.
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = (await searchParams) ?? {};
  const view = parseClientListView(params.view);
  const archived = view === "archived";
  const query = parseDirectoryParams(params, view);

  // Measurement only (perf/route-timing-baseline).
  const { practitioner, studio } = await timed("clients.identity", () =>
    requirePractitionerWithStudio(),
  );
  // Default deny: only an owner or a practitioner may use this directory.
  if (!isStaffRole(practitioner.role)) notFound();

  // The custom groups feature was removed. An old link that still carries ?group= lands on the standard directory, keeping only
  // the standard view, search, filters and sort (parseDirectoryParams already whitelists them); the group value is
  // never echoed and no other parameter is passed through.
  if (params.group !== undefined) {
    redirect(directoryHref({ view, q: query.q, filters: query.filters, sort: query.sort, lastVisit: query.lastVisit }));
  }
  const supabase = await createClient();
  const db = supabase as unknown as DirectorySupabase;
  // HON-93 legacy-consent grace (Sam, 6 Dec): the notice and the list of clients still texted under their earlier consent. Read only
  // when this studio has a current grace; the clients come through the member's own RLS-scoped client.
  const graceRoster = archived
    ? null
    : await loadStudioLegacyGraceRoster(studio, () =>
        // Every matching client, paged in stable id order (a single select stops at max_rows, 1000).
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

  // What decides the SET or its ORDER needs the whole studio's aggregate (the "no
  // upcoming" filter and the next-appointment sort need every client's next
  // appointment; "intake needs review" needs every client's newest intake form).
  // Anything else is only DISPLAYED, so it is read for the visible page's clients
  // alone: an ordinary search, name sort or page click never scans every appointment
  // and intake form (Insurance K1). The archived view reads neither.
  const needAllNext = !archived && (query.sort === "next" || query.filters.includes("no_upcoming"));
  const needAllIntake = !archived && query.filters.includes("intake_review");
  // The last-visit sort and the "not seen in N months" filter decide the set or its order, so they need every
  // client's last visit (one bounded whole-studio read, same definition). A plain page only reads its own.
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
  // undefined: not needed this request; null: needed and unavailable; a map: the whole set.
  const wholeLastVisitMap = wholeLastVisits === null ? undefined : wholeLastVisits.ok ? wholeLastVisits.value : null;
  const identityRows = source.map(projectStaffRow);
  let aggregates: DirectoryAggregates = {
    nextAppointments: wholeNext,
    intake: wholeIntake,
    lastVisits: wholeLastVisitMap,
  };
  let data = queryDirectory(identityRows, aggregates, query, clock);

  // The overview's client comes from the same authorized set; the page's rows are
  // known now, so the display-only aggregates are read for exactly those clients.
  const clientParamEarly = Array.isArray(params.client) ? params.client[0] : params.client;
  const selectedInSet = clientParamEarly ? identityRows.some((r) => r.id === clientParamEarly) : false;
  const pageIds = data.rows.map((r) => r.id);
  if (selectedInSet && clientParamEarly && !pageIds.includes(clientParamEarly)) pageIds.push(clientParamEarly);
  if (!archived && (!needAllNext || !needAllIntake)) {
    const [pageNext, pageIntake] = await Promise.all([
      needAllNext ? Promise.resolve(wholeNext) : readNextAppointments(db, studio.id, nowIso, pageIds),
      needAllIntake ? Promise.resolve(wholeIntake) : readCurrentIntake(db, studio.id, pageIds),
    ]);
    aggregates = { nextAppointments: pageNext, intake: pageIntake, lastVisits: wholeLastVisitMap };
    // Same set, order and count (neither aggregate decided them); only the shown values are now real.
    data = queryDirectory(identityRows, aggregates, query, clock);
  }

  data = { ...data, directoryEmpty: identityRows.length === 0 };

  // The overview's client comes from the same authorized set: an id that is not in
  // this view's set shows nothing and reveals nothing.
  const clientParam = Array.isArray(params.client) ? params.client[0] : params.client;
  const selected = clientParam
    ? buildDirectoryRows(identityRows, aggregates).find((r) => r.id === clientParam) ?? null
    : null;

  // Last visit: ONE batched read for the visible page (plus the open overview).
  const ids = data.rows.map((r) => r.id);
  if (selected && !ids.includes(selected.id)) ids.push(selected.id);
  // When the whole-studio read already answered, the page's cells come from it (no second read).
  const lastVisits = archived
    ? null
    : wholeLastVisits !== null
      ? wholeLastVisits
      : await readLastVisits(supabase as unknown as LastVisitSupabase, studio.id, ids, nowIso);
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

  // The overview opens under its own row (nothing above it moves). A selected client
  // that is not on the page being shown (an edited URL) is shown above the list instead.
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

      {/* HON-93: each listed client's chart carries the Request text consent card (a grace client reads as needing fresh consent). */}
      <LegacyGraceNotice roster={graceRoster} timeZone={studio.timezone || "UTC"} requestConsentHref={(id) => `/clients/${id}#text-consent`} />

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

// Two standard directory views. Plain anchor links so the active state
// survives a full page navigation; this control just toggles the ?view= param.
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
