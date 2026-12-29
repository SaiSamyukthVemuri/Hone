import { type Figure, type ReadFailure } from "./figure";
import { usableName, type NameLookup } from "./named-clients";
import { pageClients, type ClientRow, type RankBy, RANK_BYS } from "./visit-metrics";

export const CLIENTS_PAGE_SIZE = 25;
export const MAX_CLIENTS_PAGE = 10_000;

export type ClientSort = RankBy;
export const CLIENT_SORTS: readonly ClientSort[] = RANK_BYS;
export const DEFAULT_CLIENT_SORT: ClientSort = "spend";

export type ClientChip = "all" | "no_next_booking" | "beyond_usual";
export const CLIENT_CHIPS: readonly ClientChip[] = ["all", "no_next_booking", "beyond_usual"];
export const DEFAULT_CLIENT_CHIP: ClientChip = "all";

export type ClientTableFigure = {
  clientId: string;
  periodVisits: number;
  periodPaidCents: number | null;
  lifetimePaidCents: number | null;
  averageGapDays: number | null;
  lastVisitDate: string | null;
  firstVisitDate: string | null;
  hasNextBooking: boolean | null;
  beyondUsual: boolean | null;
};

export type ClientsTableRow = {
  rowKey: string;
  name: string;
  firstVisitDate: string | null;
  periodVisits: number;
  periodPaidCents: number | null;
  lifetimePaidCents: number | null;
  averageGapDays: number | null;
  lastVisitDate: string | null;
  hasNextBooking: boolean | null;
  beyondUsual: boolean | null;
};

export type ClientsTable = {
  sort: ClientSort;
  chip: ClientChip;
  seen: number;
  notListed: number;
  listed: number;
  chipCounts: { all: number; noNextBooking: number | null; beyondUsual: number | null };
  shown: number;
  page: number;
  pageCount: number;
  rowsFrom: number;
  rowsTo: number;
  rows: ClientsTableRow[];
  lifetime: { available: true } | { available: false; reason: ReadFailure };
  history: { available: true } | { available: false; reason: ReadFailure };
  paidAcrossSeenCents: number | null;
  seenWithoutConfirmedPayment: number | null;
  periodMoney: { available: true } | { available: false; reason: ReadFailure };
};

export type ClientsTotals = Pick<ClientsTable, "seen" | "notListed" | "listed" | "chipCounts" | "paidAcrossSeenCents" | "seenWithoutConfirmedPayment">;

type TotalsInput = {
  figures: readonly ClientTableFigure[];
  lookup: NameLookup;
  chip: ClientChip;
  lifetimeFailure?: ReadFailure | null;
  historyFailure?: ReadFailure | null;
  periodMoneyFailure?: ReadFailure | null;
};

type Listed = ClientRow & { f: ClientTableFigure };

function prepareClients(args: TotalsInput): Figure<{ totals: ClientsTotals; listed: Listed[] }> {
  if (!args.lookup.ok) return { available: false, reason: "read_failed" };
  const names = args.lookup.names;

  const listed: Listed[] = [];
  for (const f of args.figures) {
    if (f.periodVisits < 1) continue;
    const name = usableName(names.get(f.clientId));
    if (name === null) continue;
    listed.push({ clientId: f.clientId, name, periodVisits: f.periodVisits, periodPaidCents: args.periodMoneyFailure ? null : f.periodPaidCents, lifetimePaidCents: args.lifetimeFailure === null ? f.lifetimePaidCents : null, averageGapDays: args.historyFailure ? null : f.averageGapDays, lastVisitDate: f.lastVisitDate, f });
  }
  const counted = args.figures.filter((f) => f.periodVisits >= 1);
  const historyFailed = (args.historyFailure ?? null) !== null;
  const flagKnown = (pick: (f: ClientTableFigure) => boolean | null) => listed.every((r) => pick(r.f) !== null);
  const nextKnown = flagKnown((f) => f.hasNextBooking);
  const beyondKnown = !historyFailed && flagKnown((f) => f.beyondUsual);
  const chipCounts = {
    all: listed.length,
    noNextBooking: nextKnown ? listed.filter((r) => r.f.hasNextBooking === false).length : null,
    beyondUsual: beyondKnown ? listed.filter((r) => r.f.beyondUsual === true).length : null,
  };
  if (args.chip === "no_next_booking" && !nextKnown) return { available: false, reason: "read_failed" };
  if (args.chip === "beyond_usual" && !beyondKnown) return { available: false, reason: "read_failed" };
  const totals = {
    seen: counted.length,
    notListed: counted.length - listed.length,
    listed: listed.length,
    chipCounts,
    paidAcrossSeenCents: args.periodMoneyFailure ? null : counted.reduce((n, f) => n + (f.periodPaidCents ?? 0), 0),
    seenWithoutConfirmedPayment: args.periodMoneyFailure ? null : counted.filter((f) => f.periodPaidCents === null).length,
  };
  return { available: true, value: { totals, listed } };
}

export function clientsTableTotals(args: TotalsInput): Figure<ClientsTotals> {
  const result = prepareClients(args);
  return result.available ? { available: true, value: result.value.totals } : result;
}

export function rankClientsTable(args: TotalsInput & {
  sort: ClientSort;
  page: number;
  pageSize?: number;
  lifetimeFailure: ReadFailure | null;
}): Figure<ClientsTable> {
  const result = prepareClients(args);
  if (!result.available) return result;
  const { totals, listed } = result.value;
  const historyFailed = (args.historyFailure ?? null) !== null;
  const afterChip = args.chip === "no_next_booking" ? listed.filter((r) => r.f.hasNextBooking === false) : args.chip === "beyond_usual" ? listed.filter((r) => r.f.beyondUsual === true) : listed;
  const paged = pageClients(afterChip, args.sort, args.page, args.pageSize ?? CLIENTS_PAGE_SIZE);
  const byKey = new Map(afterChip.map((r) => [r.clientId, r.f]));
  const rows: ClientsTableRow[] = paged.rows.map((r, i) => {
    const f = byKey.get(r.clientId) as ClientTableFigure;
    return {
      rowKey: `row-${(paged.page - 1) * paged.pageSize + i + 1}`,
      name: r.name,
      firstVisitDate: historyFailed ? null : f.firstVisitDate,
      periodVisits: f.periodVisits,
      periodPaidCents: args.periodMoneyFailure ? null : f.periodPaidCents,
      lifetimePaidCents: r.lifetimePaidCents,
      averageGapDays: historyFailed ? null : f.averageGapDays,
      lastVisitDate: f.lastVisitDate,
      hasNextBooking: f.hasNextBooking,
      beyondUsual: historyFailed ? null : f.beyondUsual,
    };
  });

  return {
    available: true,
    value: {
      sort: args.sort,
      chip: args.chip,
      seen: totals.seen,
      notListed: totals.notListed,
      listed: totals.listed,
      chipCounts: totals.chipCounts,
      shown: afterChip.length,
      page: paged.page,
      pageCount: paged.pageCount,
      rowsFrom: rows.length === 0 ? 0 : (paged.page - 1) * paged.pageSize + 1,
      rowsTo: rows.length === 0 ? 0 : (paged.page - 1) * paged.pageSize + rows.length,
      rows,
      lifetime: args.lifetimeFailure === null ? { available: true } : { available: false, reason: args.lifetimeFailure },
      history: args.historyFailure ? { available: false, reason: args.historyFailure } : { available: true },
      periodMoney: args.periodMoneyFailure ? { available: false, reason: args.periodMoneyFailure } : { available: true },
      paidAcrossSeenCents: totals.paidAcrossSeenCents,
      seenWithoutConfirmedPayment: totals.seenWithoutConfirmedPayment,
    },
  };
}

export function reconcileClientsMoney(a: { clientsPaidCents: number; noClientPaidCents: number; completedVisitsCents: number }): { available: true; value: { clientsPaidCents: number; noClientPaidCents: number; completedVisitsCents: number; differenceCents: number } } {
  return { available: true, value: { ...a, differenceCents: a.completedVisitsCents - a.clientsPaidCents - a.noClientPaidCents } };
}
