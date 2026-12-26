import type { ClientListView } from "@/lib/clients/list-view";
import { directoryMatchRank, directorySortKey, matchesDirectoryQuery, normalizeDirectoryQuery } from "@/lib/clients/directory-search";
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
  view: ClientListView = "active",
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
  const { rows, nextUnavailable, intakeUnavailable } = directoryPageDetails(source, aggregates);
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

  const searchNames = params.q ? new Map(source.map((r) => [r.id, r.searchNames])) : null;
  const searchable = (r: DirectoryRow) => ({ ...r, searchNames: searchNames?.get(r.id) });
  let set = searchNames ? rows.filter((r) => matchesDirectoryQuery(searchable(r), params.q)) : rows;
  if (params.filters.includes("intake_review")) set = set.filter((r) => r.intake === "awaiting_review");
  if (params.filters.includes("no_upcoming")) set = set.filter((r) => r.next.state === "none");
  if (params.lastVisit === "none") {
    set = set.filter((r) => !lastVisits!.has(r.id));
  } else if (params.lastVisit !== "any") {
    const atLeast = lastVisitMatcher(Number(params.lastVisit), clock.nowIso, clock.timeZone);
    set = set.filter((r) => {
      const at = lastVisits!.get(r.id);
      return at !== undefined && atLeast(at);
    });
  }

  const nameKeys = new Map<DirectoryRow, string>();
  function nameKey(row: DirectoryRow): string {
    const cached = nameKeys.get(row);
    if (cached !== undefined) return cached;
    const key = directorySortKey(row);
    nameKeys.set(row, key);
    return key;
  }
  function byName(a: DirectoryRow, b: DirectoryRow): number {
    const ka = nameKey(a);
    const kb = nameKey(b);
    return (ka < kb ? -1 : ka > kb ? 1 : 0) || compareById(a, b);
  }

  if (params.sort === "next" && !nextUnavailable) {
    set.sort((a, b) => {
      const ta = a.next.state === "scheduled" ? a.next.startsAt : null;
      const tb = b.next.state === "scheduled" ? b.next.startsAt : null;
      if (ta !== null && tb !== null && ta !== tb) return ta < tb ? -1 : 1;
      if (ta !== null && tb === null) return -1;
      if (ta === null && tb !== null) return 1;
      return byName(a, b);
    });
  } else if (params.sort === "lastvisit" && !lastVisitUnavailable) {
    set.sort((a, b) => {
      const ta = lastVisits!.get(a.id) ?? null;
      const tb = lastVisits!.get(b.id) ?? null;
      if (ta !== null && tb !== null && ta !== tb) return ta < tb ? -1 : 1;
      if (ta !== null && tb === null) return -1;
      if (ta === null && tb !== null) return 1;
      return byName(a, b);
    });
  } else if (params.sort === "archived") {
    set.sort((a, b) => {
      const ta = a.archivedAt ? Date.parse(a.archivedAt) : 0;
      const tb = b.archivedAt ? Date.parse(b.archivedAt) : 0;
      return tb - ta || compareById(a, b);
    });
  } else if (params.q.length > 0) {
    const rank = new Map(set.map((r) => [r.id, directoryMatchRank(searchable(r), params.q)]));
    set.sort((a, b) => (rank.get(a.id)! - rank.get(b.id)!) || byName(a, b));
  } else {
    set.sort(byName);
  }

  const total = set.length;
  const pageCount = Math.max(1, Math.ceil(total / DIRECTORY_PAGE_SIZE));
  const page = Math.min(params.page, pageCount);
  const start = (page - 1) * DIRECTORY_PAGE_SIZE;
  const slice = set.slice(start, start + DIRECTORY_PAGE_SIZE);
  return {
    ...base,
    rows: slice,
    total,
    page,
    pageCount,
    firstIndex: slice.length === 0 ? 0 : start + 1,
    lastIndex: start + slice.length,
  };
}

export function directoryHref(state: {
  view: ClientListView;
  q?: string;
  filters?: ReadonlyArray<DirectoryFilter>;
  sort?: DirectorySort;
  lastVisit?: LastVisitFilter;
  page?: number;
  client?: string;
}): string {
  const p = new URLSearchParams();
  if (state.view !== "active") p.set("view", state.view);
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
