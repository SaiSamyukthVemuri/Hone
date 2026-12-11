import { REFERRAL_SOURCE_OPTIONS, type ReferralSourceValue } from "@/lib/booking/referral-source";

import type { Figure, FigureRead, ReadFailure } from "./figure";
import { inWindow, type PeriodWindow } from "./period";
import { visitsInWindow, visitsOf, type PractitionerFilter, type VisitFact } from "./visit-metrics";

export type SourceKey = ReferralSourceValue | "not_recorded";

export const NOT_RECORDED_LABEL = "Not recorded";

export const SOURCE_ROWS: ReadonlyArray<{ key: SourceKey; label: string }> = [
  ...REFERRAL_SOURCE_OPTIONS.map((o) => ({ key: o.value, label: o.label })),
  { key: "not_recorded", label: NOT_RECORDED_LABEL },
];

const OFFERED = new Set<string>(REFERRAL_SOURCE_OPTIONS.map((o) => o.value));

// Constraint: no CHECK on the column; a value the form never offered counts as Other, never shown.
export function sourceKeyOf(raw: string | null | undefined): SourceKey {
  if (typeof raw !== "string") return "not_recorded";
  const v = raw.trim();
  if (v.length === 0) return "not_recorded";
  return OFFERED.has(v) ? (v as ReferralSourceValue) : "other";
}

export type SourceRow = { key: SourceKey; label: string; newClients: number | null; bookings: number; collectedCents: number | null };

export type SourcesTable = {
  rows: SourceRow[];
  total: { newClients: number | null; bookings: number; collectedCents: number | null };
  newClients: { available: true } | { available: false; reason: ReadFailure };
  collected: { available: true } | { available: false; reason: ReadFailure };
};

export type SourceFact = VisitFact & { startsAt: string };

export type SourcesInput = {
  window: Pick<PeriodWindow, "startLocal" | "endLocalExclusive">;
  filter: PractitionerFilter;
  current: readonly SourceFact[];
  history: { ok: true; facts: readonly VisitFact[] } | { ok: false; reason: ReadFailure };
  sourceOf: ReadonlyMap<string, string | null>;
  money: { ok: true; byAppointment: ReadonlyMap<string, number>; totalCents: number } | { ok: false; reason: ReadFailure };
};

export function buildSourcesTable(input: SourcesInput): Figure<SourcesTable> {
  for (const f of input.current) if (!input.sourceOf.has(f.appointmentId)) return { available: false, reason: "read_failed" };
  const keyOf = (appointmentId: string): SourceKey => sourceKeyOf(input.sourceOf.get(appointmentId));

  const bookings = new Map<SourceKey, number>();
  const visits = visitsInWindow(visitsOf(input.current, input.filter), input.window);
  const bump = (m: Map<SourceKey, number>, k: SourceKey, n = 1) => m.set(k, (m.get(k) ?? 0) + n);
  for (const v of visits) bump(bookings, keyOf(v.appointmentId));

  let newClients: Map<SourceKey, number> | null = null;
  if (input.history.ok) {
    const before = new Set(
      visitsOf([...input.history.facts, ...input.current]).flatMap((v) => (v.clientId !== null && v.localDate < input.window.startLocal ? [v.clientId] : [])),
    );
    const at = new Map(input.current.map((f) => [f.appointmentId, Date.parse(f.startsAt)] as const));
    const earlier = (a: VisitFact, b: VisitFact): boolean => {
      const ta = at.get(a.appointmentId) as number;
      const tb = at.get(b.appointmentId) as number;
      return ta < tb || (ta === tb && a.appointmentId < b.appointmentId);
    };
    const first = new Map<string, VisitFact>();
    for (const v of visits) {
      if (v.clientId === null || before.has(v.clientId)) continue;
      const seen = first.get(v.clientId);
      if (!seen || earlier(v, seen)) first.set(v.clientId, v);
    }
    newClients = new Map();
    for (const v of first.values()) bump(newClients, keyOf(v.appointmentId));
  }

  let collected: Map<SourceKey, number> | null = null;
  let collectedFailure: ReadFailure | null = input.money.ok ? null : input.money.reason;
  if (input.money.ok) {
    collected = new Map();
    const dateOf = new Map(input.current.map((f) => [f.appointmentId, f.localDate] as const));
    let sum = 0;
    for (const [id, cents] of input.money.byAppointment) {
      if (!input.sourceOf.has(id)) {
        collectedFailure = "not_reconciled";
        break;
      }
      const date = dateOf.get(id);
      if (date === undefined || !inWindow(date, input.window)) {
        collectedFailure = "not_reconciled";
        break;
      }
      bump(collected, keyOf(id), cents);
      sum += cents;
    }
    if (collectedFailure === null && sum !== input.money.totalCents) collectedFailure = "not_reconciled";
    if (collectedFailure !== null) collected = null;
  }

  const rows: SourceRow[] = SOURCE_ROWS.map(({ key, label }) => ({
    key,
    label,
    newClients: newClients ? (newClients.get(key) ?? 0) : null,
    bookings: bookings.get(key) ?? 0,
    collectedCents: collected ? (collected.get(key) ?? 0) : null,
  }));
  const sum = (pick: (r: SourceRow) => number | null): number | null => (rows.some((r) => pick(r) === null) ? null : rows.reduce((n, r) => n + (pick(r) as number), 0));
  return {
    available: true,
    value: {
      rows,
      total: { newClients: sum((r) => r.newClients), bookings: rows.reduce((n, r) => n + r.bookings, 0), collectedCents: sum((r) => r.collectedCents) },
      newClients: input.history.ok ? { available: true } : { available: false, reason: input.history.reason },
      collected: collectedFailure === null ? { available: true } : { available: false, reason: collectedFailure },
    },
  };
}

export type SourcesRead = FigureRead<ReadonlyMap<string, string | null>>;
