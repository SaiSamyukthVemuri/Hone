import { known, unknown, type Fact } from "@/lib/dashboard/owner-capacity-model";

import { daysBetween, inWindow, isRealLocalDate, type LocalDate, type PeriodWindow } from "./period";

export type VisitFact = {
  appointmentId: string;
  clientId: string | null;
  localDate: LocalDate;
  practitionerId: string | null;
  status: string;
};

export type PractitionerFilter = { kind: "all" } | { kind: "one"; practitionerId: string } | { kind: "unattributed" };
export const ALL_PRACTITIONERS: PractitionerFilter = { kind: "all" };

export function matchesPractitioner(v: Pick<VisitFact, "practitionerId">, f: PractitionerFilter): boolean {
  if (f.kind === "all") return true;
  if (f.kind === "unattributed") return v.practitionerId === null;
  return v.practitionerId === f.practitionerId;
}

export function isVisit(v: Pick<VisitFact, "status" | "localDate">): boolean {
  return v.status === "completed" && isRealLocalDate(v.localDate);
}

export function visitsOf(facts: readonly VisitFact[], filter: PractitionerFilter = ALL_PRACTITIONERS): VisitFact[] {
  const seen = new Set<string>();
  const out: VisitFact[] = [];
  for (const f of facts) {
    if (!isVisit(f) || !matchesPractitioner(f, filter) || seen.has(f.appointmentId)) continue;
    seen.add(f.appointmentId);
    out.push(f);
  }
  return out;
}

export function visitsInWindow(visits: readonly VisitFact[], w: Pick<PeriodWindow, "startLocal" | "endLocalExclusive">): VisitFact[] {
  return visits.filter((v) => inWindow(v.localDate, w));
}

export function completedVisitCount(visits: readonly VisitFact[], w: Pick<PeriodWindow, "startLocal" | "endLocalExclusive">): number {
  return visitsInWindow(visits, w).length;
}

export function activeClientIds(visits: readonly VisitFact[], w: Pick<PeriodWindow, "startLocal" | "endLocalExclusive">): string[] {
  return [...new Set(visitsInWindow(visits, w).flatMap((v) => (v.clientId === null ? [] : [v.clientId])))].sort();
}

export function visitsWithoutClient(visits: readonly VisitFact[], w: Pick<PeriodWindow, "startLocal" | "endLocalExclusive">): number {
  return visitsInWindow(visits, w).filter((v) => v.clientId === null).length;
}

export function visitsPerActiveClient(visits: readonly VisitFact[], w: Pick<PeriodWindow, "startLocal" | "endLocalExclusive">): Fact<number> {
  const clients = activeClientIds(visits, w).length;
  if (clients === 0) return unknown("No client had a completed visit in this period.");
  return known(visitsInWindow(visits, w).filter((v) => v.clientId !== null).length / clients);
}

export type ReturningSplit = {
  activeClients: number;
  returning: number;
  firstTime: number;
  returningPercent: Fact<number>;
};

export function splitReturning(visits: readonly VisitFact[], w: Pick<PeriodWindow, "startLocal" | "endLocalExclusive">): ReturningSplit {
  const active = activeClientIds(visits, w);
  const before = new Set(visits.filter((v) => v.localDate < w.startLocal).flatMap((v) => (v.clientId === null ? [] : [v.clientId])));
  const returning = active.filter((id) => before.has(id)).length;
  return {
    activeClients: active.length,
    returning,
    firstTime: active.length - returning,
    returningPercent: active.length === 0 ? unknown("No client had a completed visit in this period.") : known((100 * returning) / active.length),
  };
}

export type ClientHistory = {
  clientId: string;
  visitDates: LocalDate[];
  gaps: number[];
  lastVisitDate: LocalDate | null;
  averageGapDays: Fact<number>;
};

export function clientHistories(visits: readonly VisitFact[], throughLocal: LocalDate): Map<string, ClientHistory> {
  const dates = new Map<string, Set<LocalDate>>();
  for (const v of visits) {
    if (v.localDate > throughLocal || v.clientId === null) continue;
    let s = dates.get(v.clientId);
    if (!s) dates.set(v.clientId, (s = new Set()));
    s.add(v.localDate);
  }
  const out = new Map<string, ClientHistory>();
  for (const [clientId, set] of dates) {
    const visitDates = [...set].sort();
    const gaps: number[] = [];
    for (let i = 1; i < visitDates.length; i++) gaps.push(daysBetween(visitDates[i - 1], visitDates[i]));
    out.set(clientId, {
      clientId,
      visitDates,
      gaps,
      lastVisitDate: visitDates.length ? visitDates[visitDates.length - 1] : null,
      averageGapDays: gaps.length === 0 ? unknown("Needs at least two visit dates.") : known(gaps.reduce((n, g) => n + g, 0) / gaps.length),
    });
  }
  return out;
}

export type StudioInterval = {
  pooledAverageDays: Fact<number>;
  clientsWithInterval: number;
  clientsWithoutInterval: number;
};

export function studioInterval(histories: ReadonlyMap<string, ClientHistory>): StudioInterval {
  let sum = 0;
  let n = 0;
  let withGap = 0;
  let without = 0;
  for (const h of histories.values()) {
    if (h.gaps.length === 0) {
      without++;
      continue;
    }
    withGap++;
    for (const g of h.gaps) {
      sum += g;
      n++;
    }
  }
  return {
    pooledAverageDays: n === 0 ? unknown("No client has two visit dates yet.") : known(sum / n),
    clientsWithInterval: withGap,
    clientsWithoutInterval: without,
  };
}

export const DEFAULT_BEYOND_USUAL_FACTOR = 1.5;

export function monthsBefore(d: LocalDate, months: number): LocalDate {
  const y = Number(d.slice(0, 4));
  const m = Number(d.slice(5, 7));
  const day = Number(d.slice(8, 10));
  const idx = y * 12 + (m - 1) - months;
  const ny = Math.floor(idx / 12);
  const nm = (idx % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${String(ny).padStart(4, "0")}-${String(nm).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

export function noNextBooking(args: {
  visits: readonly VisitFact[];
  clientsWithFutureBooking: ReadonlySet<string>;
  todayLocal: LocalDate;
  lookbackMonths?: number;
}): string[] {
  const from = args.lookbackMonths === undefined ? null : monthsBefore(args.todayLocal, args.lookbackMonths);
  const seen = new Set<string>();
  for (const v of args.visits) if (v.clientId !== null && (from === null || v.localDate >= from) && v.localDate <= args.todayLocal) seen.add(v.clientId);
  return [...seen].filter((id) => !args.clientsWithFutureBooking.has(id)).sort();
}

export type BeyondUsual = {
  clientIds: string[];
  notEnoughHistory: string[];
};

export function beyondUsualInterval(args: {
  histories: ReadonlyMap<string, ClientHistory>;
  clientsWithFutureBooking: ReadonlySet<string>;
  todayLocal: LocalDate;
  factor?: number;
}): BeyondUsual {
  const factor = args.factor ?? DEFAULT_BEYOND_USUAL_FACTOR;
  const flagged: string[] = [];
  const short: string[] = [];
  for (const h of args.histories.values()) {
    if (args.clientsWithFutureBooking.has(h.clientId) || h.lastVisitDate === null) continue;
    if (!h.averageGapDays.known) {
      short.push(h.clientId);
      continue;
    }
    if (daysBetween(h.lastVisitDate, args.todayLocal) > factor * h.averageGapDays.value) flagged.push(h.clientId);
  }
  return { clientIds: flagged.sort(), notEnoughHistory: short.sort() };
}

export type ClientRow = {
  clientId: string;
  name: string;
  periodVisits: number;
  periodPaidCents: number | null;
  lifetimePaidCents: number | null;
  averageGapDays: number | null;
  lastVisitDate: LocalDate | null;
};

export type RankBy = "spend" | "lifetime" | "visits" | "interval" | "last_visit" | "name";
export const RANK_BYS: readonly RankBy[] = ["spend", "lifetime", "visits", "interval", "last_visit", "name"];

function cmpText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function desc(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}
function asc(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

export function compareClients(by: RankBy): (a: ClientRow, b: ClientRow) => number {
  const tie = (a: ClientRow, b: ClientRow) => cmpText(a.name, b.name) || cmpText(a.clientId, b.clientId);
  switch (by) {
    case "spend":
      return (a, b) => desc(a.periodPaidCents, b.periodPaidCents) || desc(a.periodVisits, b.periodVisits) || tie(a, b);
    case "lifetime":
      return (a, b) => desc(a.lifetimePaidCents, b.lifetimePaidCents) || tie(a, b);
    case "visits":
      return (a, b) => desc(a.periodVisits, b.periodVisits) || desc(a.periodPaidCents, b.periodPaidCents) || tie(a, b);
    case "interval":
      return (a, b) => asc(a.averageGapDays, b.averageGapDays) || desc(a.periodVisits, b.periodVisits) || tie(a, b);
    case "last_visit":
      return (a, b) => {
        if (a.lastVisitDate === b.lastVisitDate) return tie(a, b);
        if (a.lastVisitDate === null) return 1;
        if (b.lastVisitDate === null) return -1;
        return a.lastVisitDate < b.lastVisitDate ? 1 : -1;
      };
    case "name":
      return tie;
  }
}

export function rankClients(rows: readonly ClientRow[], by: RankBy, n: number): ClientRow[] {
  const take = Math.max(1, Math.min(100, Math.trunc(Number.isFinite(n) ? n : 1)));
  return [...rows].sort(compareClients(by)).slice(0, take);
}

export function mostFrequentReturns(rows: readonly ClientRow[], n: number): ClientRow[] {
  return rankClients(rows.filter((r) => r.averageGapDays !== null), "interval", n);
}

export function pageClients(rows: readonly ClientRow[], by: RankBy, page: number, pageSize: number): { rows: ClientRow[]; page: number; pageSize: number; total: number; pageCount: number } {
  const size = Math.max(1, Math.min(100, Math.trunc(Number.isFinite(pageSize) ? pageSize : 25)));
  const p = Math.max(1, Math.trunc(Number.isFinite(page) ? page : 1));
  const sorted = [...rows].sort(compareClients(by));
  return { rows: sorted.slice((p - 1) * size, p * size), page: p, pageSize: size, total: sorted.length, pageCount: Math.max(1, Math.ceil(sorted.length / size)) };
}
