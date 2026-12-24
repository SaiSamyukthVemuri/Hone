import { totals, total, type Book, type Entry, type Source, type Statement, type Totals } from "./book";
import type { Currency } from "./money";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";
import { addDays, isDay, lastOfMonth, periodOf, type Period } from "./periods";

export const RANGES = ["this-month", "last-month", "this-week", "last-week", "custom"] as const;
export type Range = (typeof RANGES)[number];
export const RANGE_LABEL: Record<Range, string> = { "this-month": "This month", "last-month": "Last month", "this-week": "This week", "last-week": "Last week", custom: "Custom dates" };
export const STATES = ["open", "to-pay", "paid"] as const;
export type State = (typeof STATES)[number];
export const STATE_LABEL: Record<State, string> = { open: "Not in a statement yet", "to-pay": "In a statement to pay", paid: "In a settled statement" };

export type Filters = { range: Range; period: Period; practitioner: string | null; service: string | null; state: State | null; notice?: string };
type Params = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);
const MAX_DAYS = 1096;

export function readFilters(params: Params, today: string, known: { practitioners: readonly string[]; services: readonly string[] }): Filters {
  const asked = one(params.range) as Range | undefined;
  let range: Range = asked && RANGES.includes(asked) ? asked : "this-month";
  const from = one(params.from), to = one(params.to);
  const month = periodOf(today, "month", today), week = periodOf(today, "week", "2024-01-01");
  let period = month;
  let notice: string | undefined;
  if (range === "custom") {
    if (isDay(from) && isDay(to) && from <= to && to <= addDays(from, MAX_DAYS)) period = { start: from, end: to };
    else { range = "this-month"; notice = isDay(from) && isDay(to) && from <= to ? "Dates can cover up to three years. Showing this month." : "Those dates couldn't be read. Showing this month."; }
  } else if (range === "last-month") { const end = addDays(month.start, -1); period = { start: `${end.slice(0, 7)}-01`, end: lastOfMonth(end) }; }
  else if (range === "this-week") period = week;
  else if (range === "last-week") period = { start: addDays(week.start, -7), end: addDays(week.start, -1) };
  const who = one(params.who), service = one(params.service), state = one(params.state) as State | undefined;
  return { range, period, practitioner: who && known.practitioners.includes(who) ? who : null, service: service && known.services.includes(service) ? service : null, state: state && STATES.includes(state) ? state : null, ...(notice ? { notice } : {}) };
}

export function filterQuery(f: Pick<Filters, "range" | "period" | "practitioner" | "service" | "state">, change: Partial<Filters> = {}): string {
  const x = { ...f, ...change };
  const q = new URLSearchParams();
  if (x.range !== "this-month") q.set("range", x.range);
  if (x.range === "custom") { q.set("from", x.period.start); q.set("to", x.period.end); }
  if (x.practitioner) q.set("who", x.practitioner);
  if (x.service) q.set("service", x.service);
  if (x.state) q.set("state", x.state);
  const s = q.toString();
  return s ? `?${s}` : "";
}

export const csvLink = (base: string, query: string, studioId: string) => `${base}/export.csv${query}${query ? "&" : "?"}${PAGE_STUDIO_PARAM}=${studioId}`;

export function stateOf(e: Entry, statements: ReadonlyMap<string, Statement>): State {
  const s = e.statement ? statements.get(e.statement) : undefined;
  return !s ? "open" : s.payment || s.due_cents <= 0 ? "paid" : "to-pay";
}

export function shown(source: Source, book: Book, currency: Currency, f: Filters): Entry[] {
  const statements = new Map(source.statements.map((s) => [s.id, s]));
  const service = f.service ? new Set(source.visits.filter((v) => v.service_id === f.service).map((v) => v.id)) : null;
  return book.entries.filter((e) => e.currency === currency && e.on >= f.period.start && e.on <= f.period.end && (!f.practitioner || e.practitioner === f.practitioner)
    && (!service || (e.visit !== null && service.has(e.visit))) && (!f.state || (!e.pending && stateOf(e, statements) === f.state)));
}

export type Sums = Pick<Totals, "qualifying" | "earned" | "adjustments" | "commission" | "pending">;
export function sums(entries: readonly Entry[]): Sums {
  const real = entries.filter((e) => !e.pending);
  const earned = total(real.filter((e) => e.kind === "earned"));
  const commission = total(real);
  return { qualifying: real.reduce((n, e) => n + e.qualifying, 0), earned, adjustments: commission - earned, commission, pending: total(entries.filter((e) => e.pending)) };
}

export type PersonRow = Sums & { id: string; paid: number; outstanding: number; overpaid: number };
export function byPerson(source: Source, book: Book, currency: Currency, entries: readonly Entry[], period: Period): PersonRow[] {
  const ids = new Set([...entries.map((e) => e.practitioner), ...book.entries.filter((e) => e.currency === currency && !e.pending).map((e) => e.practitioner)]);
  return [...ids].map((id) => {
    const all = totals(source, book, currency, period, id);
    return { id, ...sums(entries.filter((e) => e.practitioner === id)), paid: all.paid, outstanding: all.outstanding, overpaid: all.overpaid };
  }).filter((r) => r.commission || r.pending || r.paid || r.outstanding || r.overpaid || r.qualifying);
}

export type ServiceRow = Sums & { name: string };
export function byService(source: Source, entries: readonly Entry[]): ServiceRow[] {
  const nameOf = new Map(source.visits.map((v) => [v.id, v.service ?? "No service"]));
  const groups = new Map<string, Entry[]>();
  for (const e of entries) {
    const name = e.visit === null ? "Bonuses and adjustments" : nameOf.get(e.visit) ?? e.detail.service ?? "No service";
    groups.set(name, [...(groups.get(name) ?? []), e]);
  }
  return [...groups].map(([name, es]) => ({ name, ...sums(es) })).sort((a, b) => b.commission - a.commission || (a.name < b.name ? -1 : 1));
}

export function currencies(source: Source, book: Book): Currency[] {
  const found = new Set<Currency>([...book.entries.map((e) => e.currency), ...source.statements.map((s) => s.currency)]);
  if (source.currency) found.add(source.currency);
  return [...found].sort((a, b) => (a === source.currency ? -1 : b === source.currency ? 1 : a < b ? -1 : 1));
}

export function nextPeriod(source: Source, book: Book, practitioner: string, currency: Currency): Period {
  const { period_kind: kind, period_anchor: anchor } = source.settings;
  const closed = book.closedThrough.get(`${practitioner}|${currency}`);
  // Constraint: a period with nothing in it is passed over, so a quiet month never blocks the ones after it.
  const first = book.entries.find((e) => e.practitioner === practitioner && e.currency === currency && !e.pending && e.statement === null);
  const from = first?.on ?? (closed && closed >= source.today ? addDays(closed, 1) : source.today);
  const p = periodOf(from, kind, anchor);
  return closed && p.start <= closed ? { start: addDays(closed, 1), end: p.end } : p;
}

export function linesCsvRows(entries: readonly Entry[], names: ReadonlyMap<string, string>, steps: (e: Entry) => string[], title: (e: Entry) => string, services: ReadonlyMap<string, string>) {
  return entries.map((e) => ({
    Date: e.on, Practitioner: names.get(e.practitioner) ?? "Former practitioner", Type: title(e), Service: e.visit ? services.get(e.visit) ?? e.detail.service ?? "" : "", Currency: e.currency.toUpperCase(),
    "Counts toward commission": (e.qualifying / 100).toFixed(2), Commission: (e.amount / 100).toFixed(2), Status: e.pending ? "Pending" : e.statement ? "In a statement" : "Open", "How it was worked out": steps(e).join("; "),
  }));
}
export const CSV_HEADERS = ["Date", "Practitioner", "Type", "Service", "Currency", "Counts toward commission", "Commission", "Status", "How it was worked out"] as const;
