import { workOut, type Kept, type Line, type LineDetail, type Review, type Visit } from "./engine";
import type { Currency } from "./money";
import { addDays, type Period, type PeriodKind } from "./periods";
import type { Agreement } from "./rules";

export type FrozenLine = { key: string; on: string; kind: EntryKind; visit: string | null; agreement: string | null; qualifying: number; amount: number; detail: EntryDetail };
export type Statement = {
  id: string; practitioner_id: string; currency: Currency; period_start: string; period_end: string;
  earned_cents: number; adjustment_cents: number; brought_forward_cents: number; due_cents: number;
  finalized_at: string; carried_into: string | null;
  payment: { id: string; amount_cents: number; paid_on: string; method: PaymentMethod } | null;
  lines: FrozenLine[];
};
export type PaymentMethod = "e_transfer" | "cash" | "cheque" | "payroll" | "other";
export type Adjustment = { id: string; practitioner_id: string; currency: Currency; kind: "bonus" | "correction"; amount_cents: number; on: string; reason: string; reverses_id: string | null; created_at: string };
export type Settings = { enabled: boolean; tracks_from: string; period_kind: PeriodKind; period_anchor: string; practitioner_access: boolean; revision: number; updated_at: string };
export type Source = {
  settings: Settings; today: string; fingerprint: string | null;
  currency: Currency | null;
  unlinked?: { on: string; cents: number; currency: Currency }[];
  visits: Visit[]; agreements: Agreement[]; adjustments: Adjustment[]; statements: Statement[];
};

export type EntryKind = "earned" | "refund" | "bonus" | "correction";
export type EntryDetail = Partial<LineDetail> & { reason?: string; was?: number; now?: number; first_on?: string };
export type Entry = {
  key: string; practitioner: string; on: string; at: string; currency: Currency; kind: EntryKind; visit: string | null; agreement: string | null;
  qualifying: number; amount: number; detail: EntryDetail; pending: boolean;
  statement: string | null;
};
export type Book = {
  entries: Entry[]; reviews: Review[]; closedThrough: Map<string, string>;
  held: Set<string>;
};

const lane = (practitioner: string, currency: Currency) => `${practitioner}|${currency}`;

// Constraint: finalized lines never change; a later difference becomes a correction on the first open day.
export function openBook(source: Source): Book {
  const records = { visits: source.visits, agreements: source.agreements, currency: source.currency, today: source.today };
  const { lines, reviews } = workOut(records);
  const closedThrough = new Map<string, string>();
  const frozen = new Map<string, { practitioner: string; currency: Currency; amount: number; qualifying: number; last: FrozenLine }>();
  const entries: Entry[] = [];

  for (const s of source.statements) {
    const k = lane(s.practitioner_id, s.currency);
    if ((closedThrough.get(k) ?? "") < s.period_end) closedThrough.set(k, s.period_end);
    for (const l of s.lines) {
      entries.push({ key: l.key, practitioner: s.practitioner_id, on: l.on, at: l.on, currency: s.currency, kind: l.kind, visit: l.visit, agreement: l.agreement, qualifying: l.qualifying, amount: l.amount, detail: l.detail, pending: false, statement: s.id });
      const f = frozen.get(`${s.currency}|${l.key}`);
      frozen.set(`${s.currency}|${l.key}`, { practitioner: s.practitioner_id, currency: s.currency, amount: (f?.amount ?? 0) + l.amount, qualifying: (f?.qualifying ?? 0) + l.qualifying, last: f?.last ?? l });
    }
  }

  const correction = (e: Entry, was: number, wasQualifying: number, amount: number, qualifying: number, closed: string): Entry =>
    ({ ...e, on: addDays(closed, 1), kind: "correction", amount: amount - was, qualifying: qualifying - wasQualifying, statement: null, pending: false, detail: { ...e.detail, was, now: amount, first_on: e.on } });

  // Constraint: only the owner's own word moves finalized pay to someone else.
  const paidFor = new Map<string, Set<string>>();
  for (const f of frozen.values()) if (f.last.visit && (f.amount !== 0 || f.qualifying !== 0)) paidFor.set(f.last.visit, (paidFor.get(f.last.visit) ?? new Set()).add(f.practitioner));
  const stated = new Set(source.visits.filter((v) => v.set).map((v) => v.id));
  const inReview = new Set(reviews.map((r) => r.visit));
  const held = new Set([...inReview].filter((v) => paidFor.has(v)));
  for (const l of lines) {
    const before = paidFor.get(l.visit);
    if (!before || held.has(l.visit)) continue;
    const reason = !before.has(l.practitioner) && !stated.has(l.visit) ? "confirm_people" : l.pending && frozen.has(`${l.currency}|${l.key}`) ? "not_done" : null;
    if (!reason) continue;
    held.add(l.visit);
    reviews.push({ visit: l.visit, reason });
  }

  const kept = new Map<string, Kept[]>([...held].map((v) => [v, []]));
  for (const [k, f] of frozen) if (f.last.visit && f.qualifying !== 0 && !f.last.detail.pool) kept.get(f.last.visit)?.push({ key: k.slice(f.currency.length + 1), who: f.practitioner, currency: f.currency, on: f.last.on, qualifying: f.qualifying });

  const now: Entry[] = [
    ...(held.size ? workOut({ ...records, kept }).lines : lines).map((l: Line): Entry => ({ key: l.key, practitioner: l.practitioner, on: l.on, at: l.at, currency: l.currency, kind: l.kind, visit: l.visit, agreement: l.agreement, qualifying: l.qualifying, amount: l.amount, detail: l.detail, pending: l.pending, statement: null })),
    ...source.adjustments.map((a): Entry => ({ key: `adjustment:${a.id}|${a.practitioner_id}`, practitioner: a.practitioner_id, on: a.on, at: a.created_at, currency: a.currency, kind: a.kind, visit: null, agreement: null, qualifying: 0, amount: a.amount_cents, detail: { reason: a.reason }, pending: false, statement: null })),
  ];
  const live = new Set<string>();
  for (const e of now) {
    if (e.visit && held.has(e.visit)) continue;
    const k = `${e.currency}|${e.key}`;
    const closed = closedThrough.get(lane(e.practitioner, e.currency));
    const f = frozen.get(k);
    if (e.pending) {
      if (!f) entries.push(e);
      continue;
    }
    live.add(k);
    if (f) {
      if (e.amount !== f.amount) entries.push(correction(e, f.amount, f.qualifying, e.amount, e.qualifying, closed!));
    } else if (closed && e.on <= closed) entries.push(e.kind === "bonus" || e.kind === "correction" ? { ...e, on: addDays(closed, 1), detail: { ...e.detail, first_on: e.on } } : correction(e, 0, 0, e.amount, e.qualifying, closed));
    else entries.push(e);
  }
  for (const [k, f] of frozen) {
    if (live.has(k) || f.amount === 0) continue;
    const l = f.last;
    if (l.visit && held.has(l.visit)) continue;
    const e: Entry = { key: l.key, practitioner: f.practitioner, on: l.on, at: l.on, currency: f.currency, kind: l.kind, visit: l.visit, agreement: l.agreement, qualifying: 0, amount: 0, detail: l.detail, pending: false, statement: null };
    entries.push(correction(e, f.amount, f.qualifying, 0, 0, closedThrough.get(lane(f.practitioner, f.currency))!));
  }
  entries.sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : a.at < b.at ? -1 : a.at > b.at ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { entries, reviews, closedThrough, held };
}

export type Draft = { practitioner: string; currency: Currency; period: Period; entries: Entry[]; earned: number; adjustments: number; broughtForward: number; due: number };

export function draftStatement(source: Source, book: Book, practitioner: string, currency: Currency, period: Period): Draft {
  const entries = book.entries.filter((e) => e.practitioner === practitioner && e.currency === currency && e.statement === null && !e.pending && e.on <= period.end);
  const earned = total(entries.filter((e) => e.kind === "earned"));
  const adjustments = total(entries.filter((e) => e.kind !== "earned"));
  const broughtForward = source.statements.filter((s) => s.practitioner_id === practitioner && s.currency === currency && s.due_cents < 0 && s.carried_into === null).reduce((n, s) => n + s.due_cents, 0);
  const closed = book.closedThrough.get(lane(practitioner, currency));
  const from = entries[0] && entries[0].on < period.start ? entries[0].on : period.start;
  const start = closed && from <= closed ? addDays(closed, 1) : from;
  return { practitioner, currency, period: { start: start > period.end ? period.end : start, end: period.end }, entries, earned, adjustments, broughtForward, due: earned + adjustments + broughtForward };
}

export const statementLines = (d: Draft) =>
  d.entries.map((e) => ({ key: e.key, on: e.on, kind: e.kind, visit: e.visit, agreement: e.agreement, qualifying: e.qualifying, amount: e.amount, detail: e.detail }));

export const total = (xs: readonly { amount: number }[]) => xs.reduce((n, x) => n + x.amount, 0);

export type Totals = { qualifying: number; earned: number; adjustments: number; commission: number; pending: number; paid: number; outstanding: number; overpaid: number };

// Constraint: two currencies are never added; one person's balance never hides another's, and covers every period.
export function totals(source: Source, book: Book, currency: Currency, period: Period | null, practitioner?: string): Totals {
  const mine = book.entries.filter((e) => e.currency === currency && (!practitioner || e.practitioner === practitioner));
  const shown = mine.filter((e) => !period || (e.on >= period.start && e.on <= period.end));
  const real = shown.filter((e) => !e.pending);
  const statements = source.statements.filter((s) => s.currency === currency && (!practitioner || s.practitioner_id === practitioner));
  const paidOf = (xs: Statement[]) => xs.reduce((n, s) => n + (s.payment?.amount_cents ?? 0), 0);
  const paidIn = statements.filter((s) => s.payment && (!period || (s.payment.paid_on >= period.start && s.payment.paid_on <= period.end)));
  const earned = total(real.filter((e) => e.kind === "earned"));
  const commission = total(real);
  const balances = [...new Set([...mine.map((e) => e.practitioner), ...statements.map((s) => s.practitioner_id)])]
    .map((who) => total(mine.filter((e) => !e.pending && e.practitioner === who)) - paidOf(statements.filter((s) => s.practitioner_id === who)));
  return {
    qualifying: real.reduce((n, e) => n + e.qualifying, 0),
    earned,
    adjustments: commission - earned,
    commission,
    pending: total(shown.filter((e) => e.pending)),
    paid: paidOf(paidIn),
    outstanding: balances.reduce((n, b) => n + Math.max(b, 0), 0),
    overpaid: balances.reduce((n, b) => n + Math.max(-b, 0), 0),
  };
}
