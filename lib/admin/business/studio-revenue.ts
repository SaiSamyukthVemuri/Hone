import { matches, readSort, sortKey, sortStudios, type SortBy, type SortKey } from "../studio-find";
import { entriesIn, notCompared, signedNet, standingAt, type Book, type MoneyEntry } from "./definitions";
import { one, type Filters, type RawParams } from "./period";

export type StudioSum = { subscription: number; fees: number; total: number; missing: number };
// Constraint: "complete" is the only state in which zero means that nothing was paid.
export type StudioHistory = "complete" | "partial" | "unknown";
export type StudioRevenue = {
  id: string | null; name: string; currency: string; addedAt: string | null; lastActivityAt: string | null | "unknown";
  period: StudioSum; lifetime: StudioSum; firstPaidAt: string | null; lastPaidAt: string | null; tenureDays: number | null; history: StudioHistory;
};

function sumOf(entries: readonly MoneyEntry[]): StudioSum {
  const sum = { subscription: 0, fees: 0, total: 0, missing: 0 };
  for (const e of entries) {
    const net = signedNet(e) ?? 0;
    sum[e.source === "subscription" ? "subscription" : "fees"] += net;
    sum.total += net;
    if (e.taxCents === null || !e.settled) sum.missing += 1;
  }
  return sum;
}

export function revenueByStudio(book: Book, { period, currency }: Filters): StudioRevenue[] {
  const now = Date.parse(book.now);
  const standing = standingAt(book, now + 1);
  const studios = new Map(book.studios.map((s) => [s.id, s]));
  const ever = Map.groupBy(book.entries.filter((e) => e.currency === currency), (e) => e.studioId);
  const inPeriod = Map.groupBy(entriesIn(book, period, currency), (e) => e.studioId);
  const subscribed = [...standing.values()].filter((c) => c.currency === currency && c.state !== "ended" && c.monthlyCents !== 0 && studios.has(c.studioId)).map((c) => c.studioId);
  return [...new Set([...ever.keys(), ...subscribed])].map((id): StudioRevenue => {
    const studio = id === null ? undefined : studios.get(id);
    const own = ever.get(id) ?? [];
    const change = id === null ? undefined : standing.get(id);
    const paid = own.filter((e) => e.source === "subscription" && e.kind === "payment" && e.totalCents > 0).map((e) => e.at).sort();
    const first = paid[0] ?? null;
    const until = change?.state === "ended" ? Date.parse(change.at) : now;
    const used = (book.people ?? []).filter((p) => p.studioId === id).map((p) => p.lastUsedAt).filter((at) => at !== null).sort().at(-1) ?? null;
    const paysWithoutRecord = paid.length === 0 && change?.state === "active" && change.monthlyCents !== 0;
    return {
      id, name: studio?.name ?? "Removed studio", currency, addedAt: studio?.createdAt ?? null,
      lastActivityAt: !studio ? "unknown" : studio.lastActivityAt !== undefined ? studio.lastActivityAt : book.people ? used : "unknown",
      period: sumOf(inPeriod.get(id) ?? []), lifetime: sumOf(own), firstPaidAt: first, lastPaidAt: paid.at(-1) ?? null,
      tenureDays: first === null || id === null ? null : Math.max(0, Math.floor((until - Date.parse(first)) / 86_400_000)),
      history: notCompared(book) || book.unread.length > 0 ? (paid.length > 0 ? "partial" : "unknown") : paysWithoutRecord ? "partial" : "complete",
    };
  });
}

// Constraint: null when zero would be a guess.
export const knownAmount = (row: StudioRevenue, cents: number): number | null => (cents === 0 && row.history !== "complete" ? null : cents);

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
