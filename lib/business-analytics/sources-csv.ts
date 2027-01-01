import { csvCell } from "@/lib/csv";
import { CSV_BOM, decimalAmount } from "@/lib/finance/statement-csv";

import { ANALYTICS_ACCESS_NOTE, SOURCES_BOOKINGS_NOTE, SOURCES_NEW_CLIENTS_NOTE, SOURCES_NOT_RECORDED_NOTE, SOURCES_COLLECTED_NOTE, SOURCES_TITLE } from "./copy";
import { unavailableText } from "./figure";
import { MONEY_BASIS_NOTE } from "./money-metrics";
import { FILTER_TEXT } from "./overview-csv";
import type { AnalyticsCsvView } from "./overview-model";

const PLAIN_NUMBER = /^-?\d+(\.\d{2})?$/;
const cell = (v: string): string => (PLAIN_NUMBER.test(v) ? v : csvCell(v));

export const SOURCES_CSV_COLUMNS = ["source", "new_clients", "bookings", "collected", "currency"] as const;

export function sourcesCsvFileName(range: { startLocal: string; lastLocal: string }): string {
  return `analytics-sources-${range.startLocal}-to-${range.lastLocal}.csv`;
}

export function sourcesCsv(view: AnalyticsCsvView, opts: { preparedOn: string }): string {
  const cur = view.currency ? view.currency.toUpperCase() : "";
  const rows: string[][] = [];
  rows.push([SOURCES_TITLE]);
  rows.push(["Period", view.currentLabel]);
  rows.push(["Prepared on", opts.preparedOn]);
  rows.push(["Time zone", view.timezone]);
  rows.push(["Currency", cur || "Not set"]);
  rows.push(["Team members", FILTER_TEXT[view.filterKind]]);
  rows.push(["Basis", MONEY_BASIS_NOTE]);
  rows.push(["Bookings", SOURCES_BOOKINGS_NOTE]);
  rows.push(["New clients", SOURCES_NEW_CLIENTS_NOTE]);
  rows.push(["Collected", SOURCES_COLLECTED_NOTE]);
  rows.push(["Not recorded", SOURCES_NOT_RECORDED_NOTE]);
  rows.push(["Who sees this", ANALYTICS_ACCESS_NOTE]);
  rows.push(["Contents", "Counts and totals only. No client is named in this file."]);
  rows.push([]);

  const figure = view.sources ?? { available: false as const, reason: "read_failed" as const };
  if (!figure.available) {
    rows.push(["Table", unavailableText(figure.reason)]);
    return `${CSV_BOM}${rows.map((row) => row.map(cell).join(",")).join("\n")}\n`;
  }
  const t = figure.value;
  if (!t.newClients.available) rows.push(["New clients", unavailableText(t.newClients.reason)]);
  if (!t.collected.available) rows.push(["Collected", unavailableText(t.collected.reason)]);
  rows.push([...SOURCES_CSV_COLUMNS]);
  const count = (n: number | null) => (n === null ? "Not available" : String(n));
  const money = (c: number | null) => (c === null ? "Not available" : decimalAmount(c));
  for (const r of t.rows) rows.push([r.label, count(r.newClients), String(r.bookings), money(r.collectedCents), r.collectedCents === null ? "" : cur]);
  rows.push(["Total", count(t.total.newClients), String(t.total.bookings), money(t.total.collectedCents), t.total.collectedCents === null ? "" : cur]);
  return `${CSV_BOM}${rows.map((row) => row.map(cell).join(",")).join("\n")}\n`;
}
