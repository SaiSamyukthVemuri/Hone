import { matches, readSort, sortKey, sortStudios, type SortBy, type SortKey } from "../studio-find";
import { amountOf, entriesIn, netOf, notCompared, standingAt, type Book, type Figure, type MoneyEntry } from "./definitions";
import { one, type Filters, type RawParams } from "./period";

export type StudioSum = { subscription: Figure; fees: Figure; total: Figure };
// Constraint: "complete" is the only state in which zero means that nothing was paid.
export type StudioHistory = "complete" | "partial" | "unknown";
// Constraint: dates and tenure count every currency. "plan" is set when the plan is paid in another.
export type StudioRevenue = {
  id: string | null; name: string; currency: string; addedAt: string | null; lastActivityAt: string | null | "unknown";
  period: StudioSum; lifetime: StudioSum; firstPaidAt: string | null; lastPaidAt: string | null; tenureDays: number | null; history: StudioHistory;
  plan: { currency: string; ended: boolean } | null;
};

const sumOf = (book: Book, entries: readonly MoneyEntry[]): StudioSum => ({
  subscription: netOf(book, entries.filter((e) => e.source === "subscription")), fees: netOf(book, entries.filter((e) => e.source === "platform_fee")), total: netOf(book, entries),
});

export function revenueByStudio(book: Book, { period, currency }: Filters): StudioRevenue[] {
  const now = Date.parse(book.now);
  const standing = standingAt(book, now + 1);
  const studios = new Map(book.studios.map((s) => [s.id, s]));
  const ever = Map.groupBy(book.entries.filter((e) => e.currency === currency), (e) => e.studioId);
  const plans = Map.groupBy(book.entries.filter((e) => e.source === "subscription" && e.kind === "payment" && e.totalCents > 0), (e) => e.studioId);
  const inPeriod = Map.groupBy(entriesIn(book, period, currency), (e) => e.studioId);
  const subscribed = [...standing.values()].filter((c) => c.currency === currency && c.state !== "ended" && c.monthlyCents !== 0 && studios.has(c.studioId)).map((c) => c.studioId);
  return [...new Set([...ever.keys(), ...subscribed])].map((id): StudioRevenue => {
    const studio = id === null ? undefined : studios.get(id);
    const own = ever.get(id) ?? [];
    const change = id === null ? undefined : standing.get(id);
    const payments = (plans.get(id) ?? []).toSorted((a, b) => a.at.localeCompare(b.at));
    const paidHere = payments.some((e) => e.currency === currency);
    const first = payments[0]?.at ?? null;
    const runs = change && change.state !== "ended" && change.monthlyCents !== 0;
    const planCurrency = runs ? change.currency : payments.at(-1)?.currency ?? currency;
    const until = change?.state === "ended" ? Date.parse(change.at) : now;
    const used = (book.people ?? []).filter((p) => p.studioId === id).map((p) => p.lastUsedAt).filter((at) => at !== null).sort().at(-1) ?? null;
    const paysWithoutRecord = !paidHere && change?.currency === currency && change.state === "active" && change.monthlyCents !== 0;
    return {
      id, name: studio?.name ?? "Removed studio", currency, addedAt: studio?.createdAt ?? null,
      lastActivityAt: !studio ? "unknown" : studio.lastActivityAt !== undefined ? studio.lastActivityAt : book.people ? used : "unknown",
      period: sumOf(book, inPeriod.get(id) ?? []), lifetime: sumOf(book, own), firstPaidAt: first, lastPaidAt: payments.at(-1)?.at ?? null,
      tenureDays: first === null || id === null ? null : Math.max(0, Math.floor((until - Date.parse(first)) / 86_400_000)),
      history: notCompared(book) || book.unread.length > 0 ? (paidHere ? "partial" : "unknown") : paysWithoutRecord ? "partial" : "complete",
      plan: planCurrency === currency ? null : { currency: planCurrency, ended: !runs },
    };
  });
}

// Constraint: null when zero would be a guess.
export function knownAmount({ history }: Pick<StudioRevenue, "history">, figure: Figure): number | null {
  const cents = amountOf(figure);
  return cents === 0 && history !== "complete" ? null : cents;
}

export const REVENUE_SORTS = ["total", "lifetime", "subscription", "fees", "paid", "tenure", "activity", "added", "name"] as const satisfies readonly SortKey[];
type RevenueSort = (typeof REVENUE_SORTS)[number];
export const ROWS_FIRST = 10;
const ROWS_MORE = 25;
const ROWS_MOST = 5000;
export type StudioRevenueQuery = { studio: string; by: SortBy<RevenueSort>; rows: number };
export function readStudioRevenueQuery(params: RawParams): StudioRevenueQuery {
  const rows = Number(one(params.rows));
  return { studio: one(params.studio).trim().slice(0, 100), by: readSort(params.sort, REVENUE_SORTS, "total-desc"), rows: Number.isInteger(rows) && rows > ROWS_FIRST && rows <= ROWS_MOST ? rows : ROWS_FIRST };
}

function valueOf(row: StudioRevenue, key: RevenueSort): string | number | null {
  switch (key) {
    case "name": return row.name;
    case "added": return row.addedAt;
    case "paid": return row.lastPaidAt;
    case "activity": return row.lastActivityAt === "unknown" ? null : row.lastActivityAt;
    case "tenure": return row.tenureDays;
    case "lifetime": return knownAmount(row, row.lifetime.total);
    case "subscription": case "fees": case "total": return knownAmount(row, row.period[key]);
  }
}

export type StudioRevenueList = { shown: StudioRevenue[]; found: number; all: number; more: number; ranked: boolean };
export function findStudioRevenue(rows: readonly StudioRevenue[], { studio, by, rows: limit }: StudioRevenueQuery): StudioRevenueList {
  const found = sortStudios(rows.filter((r) => matches(r.name, studio)), by, valueOf);
  const amounts: readonly SortKey[] = ["total", "lifetime", "subscription", "fees"];
  return { shown: found.slice(0, limit), found: found.length, all: rows.length, more: Math.min(ROWS_MORE, Math.max(0, found.length - limit)), ranked: !studio && by.endsWith("-desc") && amounts.includes(sortKey(by)) };
}
