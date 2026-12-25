import { rowsToCsv } from "@/lib/csv";
import { entriesIn, isReturn, signedNet, signedTax, type Book, type MoneyEntry, type MoneyKind } from "./definitions";
import { dayOf, one, type Filters, type RawParams } from "./period";

export const SOURCES = { subscription: "Subscriptions", platform_fee: "Platform fees" } as const;
export const WAYS = { in: "Collected", back: "Refunds and reversals" } as const;
export type TransactionQuery = { q: string; source: keyof typeof SOURCES | null; way: keyof typeof WAYS | null; page: number };
export const PAGE_ROWS = 25;

const known = <T extends object>(value: string, of: T): keyof T | null => (Object.hasOwn(of, value) ? (value as keyof T) : null);
export const readPage = (value: RawParams[string]) => { const n = Number(one(value)); return Number.isInteger(n) && n > 0 && n < 10_000 ? n : 1; };
export const readTransactionQuery = (params: RawParams): TransactionQuery =>
  ({ q: one(params.q).trim().slice(0, 100), source: known(one(params.source), SOURCES), way: known(one(params.way), WAYS), page: readPage(params.page) });

const SUBSCRIPTION_KIND: Record<MoneyKind, string> = { payment: "Payment", refund: "Refund", refund_failed: "Refund that failed", dispute: "Dispute", dispute_won: "Dispute won" };
export const kindName = (e: MoneyEntry) => (e.source === "platform_fee" ? (e.kind === "payment" ? "Fee" : "Fee returned") : SUBSCRIPTION_KIND[e.kind]);

export type Transaction = { entry: MoneyEntry; studio: string };
export function findTransactions(book: Book, { period, currency }: Filters, { q, source, way }: Omit<TransactionQuery, "page">): Transaction[] {
  const names = new Map(book.studios.map((s) => [s.id, s.name]));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return entriesIn(book, period, currency)
    .map((entry) => ({ entry, studio: (entry.studioId && names.get(entry.studioId)) || "Removed studio" }))
    .filter(({ entry, studio }) => {
      const text = (studio + " " + entry.record).toLowerCase();
      return (!source || entry.source === source) && (!way || (way === "back") === isReturn(entry)) && words.every((word) => text.includes(word));
    })
    .sort((a, b) => b.entry.at.localeCompare(a.entry.at) || b.entry.id.localeCompare(a.entry.id));
}

const units = (cents: number | null) => (cents === null ? null : cents / 100);
const HEADERS = ["Date (Toronto)", "Time (UTC)", "Studio", "Source", "Type", "Currency", "Total with tax", "Tax", "Hone revenue", "Tax off", "Complete", "Record", "Data"];
export function transactionsCsv(book: Book, rows: readonly Transaction[]): string {
  return rowsToCsv(HEADERS, rows.map(({ entry: e, studio }) => ({
    "Date (Toronto)": dayOf(e.at), "Time (UTC)": e.at, Studio: studio, Source: SOURCES[e.source], Type: kindName(e), Currency: e.currency,
    "Total with tax": units(isReturn(e) && (signedNet(e) ?? -1) <= 0 ? -e.totalCents : e.totalCents), Tax: units(signedTax(e)), "Hone revenue": units(signedNet(e)),
    "Tax off": e.taxOff ? "Yes" : "No", Complete: e.taxCents === null ? "No, tax not known" : e.settled ? "Yes" : "No, returned fee not checked yet", Record: e.record,
    Data: { live: "Live", test: "Stripe test mode", sample: "Sample" }[book.mode],
  })));
}

export type StudioRevenue = { id: string | null; name: string; subscription: number; fees: number; net: number; missing: number };
export function revenueByStudio(rows: readonly Transaction[]): StudioRevenue[] {
  const of = new Map<string | null, StudioRevenue>();
  for (const { entry, studio } of rows) {
    const row = of.get(entry.studioId) ?? { id: entry.studioId, name: studio, subscription: 0, fees: 0, net: 0, missing: 0 };
    const net = signedNet(entry) ?? 0;
    of.set(entry.studioId, { ...row, net: row.net + net, missing: row.missing + (entry.taxCents === null || !entry.settled ? 1 : 0), subscription: row.subscription + (entry.source === "subscription" ? net : 0), fees: row.fees + (entry.source === "platform_fee" ? net : 0) });
  }
  return [...of.values()].sort((a, b) => b.net - a.net || a.name.localeCompare(b.name));
}
