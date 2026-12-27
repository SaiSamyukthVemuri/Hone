import { directorySortKey, normalizeDirectoryQuery, prepareDirectorySearch } from "@/lib/clients/directory-search";
import type { DirectoryIdentityRow } from "@/lib/clients/directory-rules";
import { lastVisitMatcher, parseLastVisitFilter, type LastVisitFilter } from "@/lib/clients/last-visit-filter";

export const DIRECTORY_PAGE_SIZE = 25;

export type IntakeStatusValue = "in_progress" | "submitted" | "reviewed";
export type IntakeState = "not_submitted" | "awaiting_review" | "reviewed" | "unavailable";
export type NextAppointment =
  | { state: "scheduled"; startsAt: string }
  | { state: "none" }
  | { state: "unavailable" };

export type DirectoryFilter = "intake_review" | "no_upcoming";
export type DirectorySort = "name" | "next" | "lastvisit" | "archived";

export type DirectoryParams = {
  q: string;
  filters: DirectoryFilter[];
  sort: DirectorySort;
  lastVisit: LastVisitFilter;
  page: number;
};

export type DirectoryAggregates = {
  nextAppointments: ReadonlyMap<string, string> | null;
  intake: ReadonlyMap<string, IntakeStatusValue> | null;
  lastVisits?: ReadonlyMap<string, string> | null;
};

export type DirectoryClock = { nowIso: string; timeZone: string };

type DirectoryDisplayIdentity = Omit<DirectoryIdentityRow, "searchNames">;

export type DirectoryRow = DirectoryDisplayIdentity & {
  next: NextAppointment;
  intake: IntakeState;
};

export type DirectoryPage = {
  rows: DirectoryRow[];
  total: number;
  page: number;
  pageCount: number;
  pageSize: number;
  firstIndex: number;
  lastIndex: number;
  directoryEmpty: boolean;
  blockedFilters: DirectoryFilter[];
  sortDegraded: boolean;
  nextUnavailable: boolean;
  intakeUnavailable: boolean;
  lastVisitUnavailable: boolean;
  lastVisitBlocked: boolean;
};

const FILTERS: ReadonlyArray<DirectoryFilter> = ["intake_review", "no_upcoming"];

function one(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

export function parseDirectoryParams(
  sp: Record<string, string | string[] | undefined>,
  view: "active" | "archived" = "active",
): DirectoryParams {
  const q = normalizeDirectoryQuery(one(sp.q));
  const rawFilters = ([] as string[]).concat(sp.filter ?? []);
  const filters = view === "archived" ? [] : FILTERS.filter((f) => rawFilters.includes(f));
  const rawSort = one(sp.sort);
  const sort: DirectorySort =
    view === "archived"
      ? rawSort === "name" ? "name" : "archived"
      : rawSort === "next" ? "next" : rawSort === "lastvisit" ? "lastvisit" : "name";
  const lastVisit: LastVisitFilter = view === "archived" ? "any" : parseLastVisitFilter(sp.lastvisit);
  const n = Number.parseInt(one(sp.page) ?? "1", 10);
  const page = Number.isFinite(n) && n >= 1 ? Math.min(n, 100000) : 1;
  return { q, filters, sort, lastVisit, page };
}

function intakeState(status: IntakeStatusValue | undefined): IntakeState {
  if (status === "submitted") return "awaiting_review";
  if (status === "reviewed") return "reviewed";
  return "not_submitted";
}

function compareById(a: { id: string }, b: { id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function buildDirectoryRows(
  source: ReadonlyArray<DirectoryDisplayIdentity>,
  aggregates: DirectoryAggregates,
): DirectoryRow[] {
  const nextUnavailable = aggregates.nextAppointments === null;
  const intakeUnavailable = aggregates.intake === null;
  return source.map((src) => {
    const r = { id: src.id, displayName: src.displayName, pronouns: src.pronouns, email: src.email, phone: src.phone, archivedAt: src.archivedAt };
    const startsAt = aggregates.nextAppointments?.get(r.id);
    return {
      ...r,
      next: nextUnavailable
        ? { state: "unavailable" }
        : startsAt
          ? { state: "scheduled", startsAt }
          : { state: "none" },
      intake: intakeUnavailable ? "unavailable" : intakeState(aggregates.intake?.get(r.id)),
    };
  });
}

export function directoryPageDetails(
  source: ReadonlyArray<DirectoryDisplayIdentity>,
  aggregates: Pick<DirectoryAggregates, "nextAppointments" | "intake">,
): Pick<DirectoryPage, "rows" | "nextUnavailable" | "intakeUnavailable"> {
  return {
    rows: buildDirectoryRows(source, aggregates),
    nextUnavailable: aggregates.nextAppointments === null,
    intakeUnavailable: aggregates.intake === null,
  };
}

export function queryDirectory(
  source: ReadonlyArray<DirectoryIdentityRow>,
  aggregates: DirectoryAggregates,
  params: DirectoryParams,
  clock: DirectoryClock = { nowIso: new Date().toISOString(), timeZone: "UTC" },
): DirectoryPage {
  const nextUnavailable = aggregates.nextAppointments === null;
  const intakeUnavailable = aggregates.intake === null;
  const lastVisits = aggregates.lastVisits ?? null;
  const needsLastVisit = params.sort === "lastvisit" || params.lastVisit !== "any";
  const lastVisitUnavailable = needsLastVisit && lastVisits === null;
  const lastVisitBlocked = params.lastVisit !== "any" && lastVisitUnavailable;

  const blockedFilters = params.filters.filter(
    (f) => (f === "no_upcoming" && nextUnavailable) || (f === "intake_review" && intakeUnavailable),
  );
  const sortDegraded = params.sort === "next" && nextUnavailable;

  const base = {
    page: 1,
    pageCount: 1,
    pageSize: DIRECTORY_PAGE_SIZE,
    firstIndex: 0,
    lastIndex: 0,
    directoryEmpty: source.length === 0,
    blockedFilters,
    sortDegraded,
    nextUnavailable,
    intakeUnavailable,
    lastVisitUnavailable,
    lastVisitBlocked,
  };
  if (blockedFilters.length > 0 || lastVisitBlocked) return { ...base, rows: [], total: 0 };

  const match = params.q ? prepareDirectorySearch(params.q) : null;
  const needsReview = params.filters.includes("intake_review");
  const noUpcoming = params.filters.includes("no_upcoming");
  const atLeast = params.lastVisit === "none" || params.lastVisit === "any"
    ? null : lastVisitMatcher(Number(params.lastVisit), clock.nowIso, clock.timeZone);
  const sortNext = params.sort === "next" && !nextUnavailable;
  const sortLast = params.sort === "lastvisit" && !lastVisitUnavailable;
  type Candidate = { row: DirectoryIdentityRow; score: number; key: string; time: string | null };
  const set: Candidate[] = [];
  for (const row of source) {
    if (needsReview && aggregates.intake?.get(row.id) !== "submitted") continue;
    const next = sortNext || noUpcoming ? aggregates.nextAppointments?.get(row.id) : null;
    if (noUpcoming && next) continue;
    if (params.lastVisit === "none" && lastVisits!.has(row.id)) continue;
    const last = atLeast || sortLast ? lastVisits!.get(row.id) : undefined;
    if (atLeast && (last === undefined || !atLeast(last))) continue;
    const score = match ? match(row) : 0;
    if (score === null) continue;
    set.push({
      row,
      score,
      key: params.sort === "archived" ? "" : directorySortKey(row),
      time: sortNext ? next || null : last ?? null,
    });
  }
  function byName(a: Candidate, b: Candidate): number {
    return (a.key < b.key ? -1 : a.key > b.key ? 1 : 0) || compareById(a.row, b.row);
  }
  if (sortNext || sortLast) {
    set.sort((a, b) => {
      if (a.time === b.time) return byName(a, b);
      if (a.time === null) return 1;
      if (b.time === null) return -1;
      return a.time < b.time ? -1 : 1;
    });
  } else if (params.sort === "archived") {
    set.sort(({ row: a }, { row: b }) => {
      const ta = a.archivedAt ? Date.parse(a.archivedAt) : 0;
      const tb = b.archivedAt ? Date.parse(b.archivedAt) : 0;
      return tb - ta || compareById(a, b);
    });
  } else {
    set.sort((a, b) => a.score - b.score || byName(a, b));
  }

  const total = set.length;
  const pageCount = Math.max(1, Math.ceil(total / DIRECTORY_PAGE_SIZE));
  const page = Math.min(params.page, pageCount);
  const start = (page - 1) * DIRECTORY_PAGE_SIZE;
  const slice = set.slice(start, start + DIRECTORY_PAGE_SIZE);
  return {
    ...base,
    rows: buildDirectoryRows(slice.map(({ row }) => row), aggregates),
    total,
    page,
    pageCount,
    firstIndex: slice.length === 0 ? 0 : start + 1,
    lastIndex: start + slice.length,
  };
}

export function directoryHref(state: {
  view: "active" | "archived";
  q?: string;
  filters?: ReadonlyArray<DirectoryFilter>;
  sort?: DirectorySort;
  lastVisit?: LastVisitFilter;
  page?: number;
  client?: string;
}): string {
  const p = new URLSearchParams();
  if (state.view === "archived") p.set("view", "archived");
  if (state.q) p.set("q", state.q);
  for (const f of state.filters ?? []) p.append("filter", f);
  if (state.sort === "next") p.set("sort", "next");
  if (state.sort === "lastvisit") p.set("sort", "lastvisit");
  if (state.lastVisit && state.lastVisit !== "any") p.set("lastvisit", state.lastVisit);
  if (state.sort === "name" && state.view === "archived") p.set("sort", "name");
  if (state.page && state.page > 1) p.set("page", String(state.page));
  if (state.client) p.set("client", state.client);
  const qs = p.toString();
  return qs ? `/clients?${qs}` : "/clients";
}

export function overviewRowLinkId(clientId: string): string {
  return `client-open-${clientId}`;
}
