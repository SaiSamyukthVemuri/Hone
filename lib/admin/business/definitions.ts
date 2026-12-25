import { addDays } from "@/lib/booking/tz";
import type { PlanGroup } from "../studio-directory";
import { dayOf, endOfDay, startOfDay, type DayRange } from "./period";

export type MoneyKind = "payment" | "refund" | "refund_failed" | "dispute" | "dispute_won";
export type TaxPart = { place: string; tax: string; cents: number };
export type MoneyEntry = {
  id: string;
  kind: MoneyKind;
  source: "subscription" | "platform_fee";
  studioId: string | null;
  at: string;
  currency: string;
  totalCents: number;
  // Constraint: null means that Stripe did not say how much is tax. It is never counted as a known zero.
  taxCents: number | null;
  taxes: TaxPart[];
  taxOff: boolean;
  record: string;
  // Constraint: false means that a returned fee was not compared with Stripe yet, so the net can still fall.
  settled: boolean;
};
export type PlanName = "solo" | "studio" | "custom";
export type SubscriptionState = "active" | "past_due" | "paused" | "ended";
export type SubscriptionChange = {
  studioId: string; at: string; state: SubscriptionState; plan: PlanName; monthlyCents: number | null; currency: string; endsAt: string | null;
};
export type Access = "subscription" | "free" | "internal" | "none";
export type Ground = PlanGroup | "suspended" | "archived" | "closure_unread";
export type BookStudio = {
  id: string; name: string; access: Access; grandfathered: boolean; trialUntil: string | null; country: string | null; region: string | null;
  createdAt: string; renewsAt: string | null; subscription: string | null;
  lastActivityAt?: string | null | "unknown"; ground?: Ground;
};
export type StudioRole = "owner" | "practitioner" | "receptionist";
export type Person = { key: string; studioId: string; role: StudioRole; joinedAt: string; lastUsedAt: string | null; lastUsedUnread?: true };
export type Comparison = { state: "ok" | "never" | "failed" | "running"; at: string | null; coversFrom: string | null };
export type StripeCost = { at: string; currency: string; cents: number };
export type Book = {
  now: string;
  mode: "live" | "test" | "sample";
  entries: MoneyEntry[];
  changes: SubscriptionChange[];
  studios: BookStudio[];
  people: Person[] | null;
  costs: StripeCost[];
  compared: Comparison;
  unread: string[];
};

export const notCompared = (book: Pick<Book, "mode" | "compared">) => book.mode !== "sample" && (book.compared.state === "never" || book.compared.state === "failed");
// Constraint: an empty history that was never compared with Stripe does not say who pays. Never count it.
export const historyUnknown = (book: Pick<Book, "mode" | "compared" | "changes" | "unread">) => book.unread.includes("subscriptions") || (notCompared(book) && book.changes.length === 0);

// Constraint: with nothing known behind it a figure is "unknown", never zero.
export type Figure = { state: "value"; amount: number } | { state: "incomplete"; amount: number; missing: number } | { state: "unknown"; missing: number } | { state: "failed" };
export const amountOf = (f: Figure): number | null => (f.state === "failed" || f.state === "unknown" ? null : f.amount);
export const missingOf = (f: Figure): number => (f.state === "incomplete" || f.state === "unknown" ? f.missing : 0);
const figureOf = (amount: number, known: number, missing: number): Figure =>
  missing === 0 ? { state: "value", amount } : known === 0 ? { state: "unknown", missing } : { state: "incomplete", amount, missing };

const SIGN: Record<MoneyKind, 1 | -1> = { payment: 1, refund_failed: 1, dispute_won: 1, refund: -1, dispute: -1 };
export const isReturn = (e: MoneyEntry) => e.kind !== "payment";
export const signedNet = (e: MoneyEntry): number | null => (e.taxCents === null ? null : SIGN[e.kind] * (e.totalCents - e.taxCents));
export const signedTax = (e: MoneyEntry): number | null => (e.taxCents === null ? null : SIGN[e.kind] * e.taxCents);

export function entriesIn(book: Pick<Book, "entries">, range: DayRange, currency: string): MoneyEntry[] {
  const from = startOfDay(range.from);
  const to = endOfDay(range.to);
  return book.entries.filter((e) => { const at = Date.parse(e.at); return e.currency === currency && at >= from && at < to; });
}

function sum(book: Pick<Book, "unread">, entries: readonly MoneyEntry[], pick: (e: MoneyEntry) => number | null, unsettledCounts = true): Figure {
  if (book.unread.includes("money")) return { state: "failed" };
  let amount = 0;
  let known = 0;
  let missing = 0;
  for (const e of entries) {
    const part = pick(e);
    if (part === null || (unsettledCounts && !e.settled)) missing += 1;
    if (part === null) continue;
    known += 1;
    amount += part;
  }
  return figureOf(amount, known, missing);
}
export const netOf = (book: Pick<Book, "unread">, entries: readonly MoneyEntry[]): Figure => sum(book, entries, signedNet);

export type SourceLine = { collected: Figure; returned: Figure; net: Figure };
export type Revenue = { total: SourceLine; subscription: SourceLine; fees: SourceLine };

export function revenueOf(book: Book, range: DayRange, currency: string): Revenue {
  const all = entriesIn(book, range, currency);
  const line = (list: MoneyEntry[]): SourceLine => ({
    collected: sum(book, list.filter((e) => !isReturn(e)), signedNet, false),
    returned: sum(book, list, (e) => (isReturn(e) ? signedNet(e) : e.settled ? 0 : null)),
    net: sum(book, list, signedNet),
  });
  return { total: line(all), subscription: line(all.filter((e) => e.source === "subscription")), fees: line(all.filter((e) => e.source === "platform_fee")) };
}

export function runningRevenue(book: Book, range: DayRange, currency: string, pick: (e: MoneyEntry) => number | null = signedNet): number[] {
  const byDay = new Map<string, number>();
  for (const e of entriesIn(book, range, currency)) byDay.set(dayOf(e.at), (byDay.get(dayOf(e.at)) ?? 0) + (pick(e) ?? 0));
  const out: number[] = [];
  let total = 0;
  for (let day = range.from; day <= range.to; day = addDays(day, 1)) out.push((total += byDay.get(day) ?? 0));
  return out;
}

export function changeOf(now: number, before: number): number | null {
  return before > 0 ? ((now - before) / before) * 100 : null;
}

export type Standing = Map<string, SubscriptionChange>;
export function standingAt(book: Pick<Book, "changes">, before: number): Standing {
  const at: Standing = new Map();
  for (const c of book.changes) if (Date.parse(c.at) < before) {
    const known = at.get(c.studioId);
    if (!known || Date.parse(known.at) <= Date.parse(c.at)) at.set(c.studioId, c);
  }
  return at;
}
export const isPaying = (c: SubscriptionChange | undefined): c is SubscriptionChange => c?.state === "active" && c.monthlyCents !== 0;
export const payingOf = (at: Standing) => [...at.values()].filter(isPaying);

// Constraint: paying, renewing and ending count every currency. Only inCurrency belongs to the figure.
export type Recurring = { figure: Figure; paying: number; inCurrency: number; renewing: number; ending: number; rates: Rate[] };
export type Rate = { key: string; plan: PlanName; monthlyCents: number; count: number; cents: number };

export function recurringOf(book: Book, at: Standing, currency: string): Recurring {
  const paying = payingOf(at);
  const own = paying.filter((c) => c.currency === currency);
  const missing = own.filter((c) => c.monthlyCents === null).length;
  const amount = own.reduce((total, c) => total + (c.monthlyCents ?? 0), 0);
  const rates = new Map<string, Rate>();
  for (const c of own) {
    if (c.monthlyCents === null) continue;
    const plan = c.monthlyCents === 100 ? "custom" : c.plan;
    const key = plan + c.monthlyCents;
    const rate = rates.get(key) ?? { key, plan, monthlyCents: c.monthlyCents, count: 0, cents: 0 };
    rates.set(key, { ...rate, count: rate.count + 1, cents: rate.cents + c.monthlyCents });
  }
  const ending = paying.filter((c) => c.endsAt).length;
  return {
    figure: book.unread.includes("subscriptions") ? { state: "failed" } : figureOf(amount, own.length - missing, missing),
    paying: paying.length, inCurrency: own.length, renewing: paying.length - ending, ending, rates: [...rates.values()].sort((a, b) => b.cents - a.cents),
  };
}

export type Movement = { opening: number; joined: string[]; returned: string[]; lost: string[]; unpaid: string[]; closing: number; churn: number | null };
export function movementOf(book: Pick<Book, "changes">, range: DayRange): Movement {
  const start = startOfDay(range.from);
  const opening = standingAt(book, start);
  const closing = standingAt(book, endOfDay(range.to));
  const everPaid = new Set(book.changes.filter((c) => Date.parse(c.at) < start && isPaying(c)).map((c) => c.studioId));
  const wasPaying = new Set(payingOf(opening).map((c) => c.studioId));
  const isNow = new Set(payingOf(closing).map((c) => c.studioId));
  const gained = [...isNow].filter((id) => !wasPaying.has(id));
  const gone = [...wasPaying].filter((id) => !isNow.has(id));
  const lost = gone.filter((id) => closing.get(id)?.state === "ended");
  return {
    opening: wasPaying.size, joined: gained.filter((id) => !everPaid.has(id)), returned: gained.filter((id) => everPaid.has(id)),
    lost, unpaid: gone.filter((id) => !lost.includes(id)), closing: isNow.size,
    churn: wasPaying.size > 0 ? (lost.length / wasPaying.size) * 100 : null,
  };
}

export const SUBSCRIPTION_GROUPS = ["paying", "renewing", "ending", "left", "past_due", "paused", "free", "trial", "grandfathered", "canceled", "internal"] as const;
export type SubscriptionGroup = (typeof SUBSCRIPTION_GROUPS)[number];
export type SubscriptionRow = { studio: BookStudio; change: SubscriptionChange | null; groups: SubscriptionGroup[]; removed?: true };
export function subscriptionRows(book: Book, at: Standing): SubscriptionRow[] {
  return book.studios.flatMap((studio): SubscriptionRow[] => {
    const change = at.get(studio.id) ?? null;
    const groups: SubscriptionGroup[] = [];
    if (studio.access === "internal") groups.push("internal");
    else if (change && change.state !== "ended") {
      if (isPaying(change)) groups.push("paying", change.endsAt ? "ending" : "renewing");
      if (change.state === "past_due" || change.state === "paused") groups.push(change.state);
    } else if (studio.access === "free") groups.push("free");
    else if (change?.state === "ended") groups.push("canceled");
    if (studio.access === "free" && studio.trialUntil) groups.push("trial");
    if (studio.grandfathered) groups.push("grandfathered");
    return groups.length > 0 ? [{ studio, change, groups }] : [];
  });
}
export const eligibleOf = (rows: readonly SubscriptionRow[]) =>
  rows.filter(({ groups }) => !groups.includes("internal") && groups.some((g) => g === "paying" || g === "past_due" || g === "paused" || g === "free"));

export type TaxPlace = { place: string; collected: number; refunded: number; net: number };
export type TaxSummary = { collected: Figure; refunded: Figure; net: Figure; places: TaxPlace[]; unplaced: number };
export function taxOf(book: Book, range: DayRange, currency: string, place: string | null = null): TaxSummary {
  const entries = entriesIn(book, range, currency).filter((e) => e.source === "subscription");
  const inPlace = (p: string) => place === null || p === place || p.startsWith(place + "-");
  const places = new Map<string, TaxPlace>();
  let unplaced = 0;
  for (const e of entries) {
    if (e.taxCents === null) continue;
    for (const part of e.taxes) {
      const row = places.get(part.place) ?? { place: part.place, collected: 0, refunded: 0, net: 0 };
      const signed = SIGN[e.kind] * part.cents;
      places.set(part.place, { place: part.place, collected: row.collected + (isReturn(e) ? 0 : signed), refunded: row.refunded - (isReturn(e) ? signed : 0), net: row.net + signed });
    }
    unplaced += SIGN[e.kind] * (e.taxCents - e.taxes.reduce((total, p) => total + p.cents, 0));
  }
  const share = (e: MoneyEntry) => (e.taxCents === null ? null : place === null ? e.taxCents : e.taxes.filter((p) => inPlace(p.place)).reduce((total, p) => total + p.cents, 0));
  const signed = (e: MoneyEntry) => { const part = share(e); return part === null ? null : SIGN[e.kind] * part; };
  return {
    collected: sum(book, entries.filter((e) => !isReturn(e)), signed, false),
    refunded: sum(book, entries.filter(isReturn), (e) => { const part = signed(e); return part === null ? null : -part; }, false),
    net: sum(book, entries, signed, false),
    places: [...places.values()].filter((p) => inPlace(p.place)).sort((a, b) => b.net - a.net),
    unplaced: place === null ? unplaced : 0,
  };
}
export const taxOffInvoices = (book: Pick<Book, "entries">) => book.entries.filter((e) => e.kind === "payment" && e.taxOff).sort((a, b) => a.at.localeCompare(b.at));

const ACTIVE_DAYS = 30;
export type Users = { total: number; active: number; roles: Record<StudioRole, number> };
export const studiosAt = (book: Pick<Book, "studios">, before: number) => book.studios.filter((s) => Date.parse(s.createdAt) < before);
export const isClosed = ({ ground }: BookStudio) => ground === "suspended" || ground === "archived";
export function peopleOf(book: Pick<Book, "people">, studios: readonly BookStudio[]): Person[] | null {
  const ids = new Set(studios.map((s) => s.id));
  return book.people && book.people.filter((p) => ids.has(p.studioId));
}
export function usersOf(book: Book, studios: readonly BookStudio[], role: StudioRole | null = null): Users | null {
  const here = peopleOf(book, studios);
  if (!here) return null;
  const since = Date.parse(book.now) - ACTIVE_DAYS * 86_400_000;
  const rank: Record<StudioRole, number> = { owner: 0, practitioner: 1, receptionist: 2 };
  // Constraint: people of a suspended or archived studio count, but a place there is never an active one.
  const open = new Set(studios.filter((s) => !isClosed(s)).map((s) => s.id));
  const active = new Set(here.filter((p) => open.has(p.studioId) && p.lastUsedAt !== null && Date.parse(p.lastUsedAt) >= since).map((p) => p.key));
  const people = new Map<string, Person>();
  for (const p of here) {
    const known = people.get(p.key);
    people.set(p.key, known && rank[known.role] <= rank[p.role] ? known : p);
  }
  const roles: Record<StudioRole, number> = { owner: 0, practitioner: 0, receptionist: 0 };
  for (const p of people.values()) roles[p.role] += 1;
  const counted = [...people.values()].filter((p) => role === null || p.role === role);
  return { total: counted.length, active: counted.filter((p) => active.has(p.key)).length, roles };
}

export function costsOf(book: Book, range: DayRange, currency: string): number | null {
  const from = startOfDay(range.from);
  const to = endOfDay(range.to);
  const own = book.costs.filter((c) => c.currency === currency && Date.parse(c.at) >= from && Date.parse(c.at) < to);
  return own.length > 0 ? own.reduce((total, c) => total + c.cents, 0) : null;
}

export function currenciesOf(book: Book): string[] {
  return [...new Set(["USD", "CAD", ...book.entries.map((e) => e.currency), ...book.changes.map((c) => c.currency)])];
}
