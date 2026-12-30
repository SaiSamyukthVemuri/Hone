import { localDateString } from "@/lib/booking/tz";
import { type Fact } from "@/lib/dashboard/owner-capacity-model";
import { COLLECTED_KINDS, treatmentMoney } from "@/lib/finance/statement";
import { classifyVisit, keptCents } from "@/lib/finance/statement-document";
import { assembleClientInputs, type AssembleAppointment, type AssembleResult } from "@/lib/finance/statement-document-assemble";
import type { MoneyRows } from "@/lib/finance/statement-money-read";

import { FORMER_TEAM_MEMBER_LABEL, UNATTRIBUTED_LABEL, UNNAMED_TEAM_MEMBER_LABEL } from "./copy";
import type { Figure, FigureRead, ReadFailure } from "./figure";
import {
  averagePaidPerVisit,
  classifyMoney,
  collectedCaveats,
  collectedForFilter,
  collectionsSeries,
  headlineCollected,
  percentChange,
  practitionerBucketsReconcile,
  splitCollected,
  type AveragePaid,
  type Change,
  type CollectedCaveats,
  type CollectedSplit,
  type PaidVisit,
  type SeriesPoint,
} from "./money-metrics";
import { clientsTableTotals, type ClientsTotals, rankClientsTable, reconcileClientsMoney, type ClientChip, type ClientSort, type ClientTableFigure, type ClientsTable } from "./clients-table";
import { rankNamedClients, type ClientFigure, type NameLookup, type NamedClients } from "./named-clients";
import { bucketUnit, bucketsOf, statementsClaim, type PeriodWindow, type ResolvedPeriod, type StatementsClaim, type BucketUnit } from "./period";
import { reconcileWithStatement } from "./reconcile";
import { buildSourcesTable, type SourcesTable } from "./sources-model";
import { serviceValueToCollected, type CompletedVisitMoney, type ReconciliationLine } from "./reconciliation-line";
import { PRICE_EVIDENCE_CLASSES, resolveVisits, serviceValue, type PriceCandidate, type PriceEvidenceClass } from "./service-value";
import {
  activeClientIds,
  beyondUsualInterval,
  clientHistories,
  completedVisitCount,
  matchesPractitioner,
  noNextBooking,
  splitReturning,
  studioInterval,
  visitsInWindow,
  visitsOf,
  visitsPerActiveClient,
  visitsWithoutClient,
  type PractitionerFilter,
  type ReturningSplit,
  type StudioInterval,
  type VisitFact,
} from "./visit-metrics";

export type WindowData = { appointments: readonly AssembleAppointment[]; money: FigureRead<MoneyRows> };

export type HistoryData = { appointments: readonly AssembleAppointment[] };
export type CollectedDifference = { direction: "more" | "less" | "same"; cents: number };
export function collectedDifference(nowCents: number, previousCents: number | null): CollectedDifference | null {
  if (previousCents === null) return null;
  const d = nowCents - previousCents;
  return { direction: d > 0 ? "more" : d < 0 ? "less" : "same", cents: Math.abs(d) };
}

export type FollowThroughData = { past: readonly AssembleAppointment[]; future: readonly AssembleAppointment[] };

export type PractitionerInfo = { id: string; displayName: string | null; active: boolean };

export type OverviewInput = {
  timezone: string;
  currency: string | null;
  nowIso: string;
  period: ResolvedPeriod;
  filter: PractitionerFilter;
  current: FigureRead<WindowData>;
  comparison: FigureRead<WindowData>;
  practitioners: readonly PractitionerInfo[];
  history: FigureRead<HistoryData>;
  followThrough: FigureRead<FollowThroughData>;
  classesRead: readonly PriceEvidenceClass[];
  names?: NameLookup;
  clients?: { sort: ClientSort; chip: ClientChip; page: number; lifetimeHistory: FigureRead<WindowData> };
  sources?: FigureRead<ReadonlyMap<string, string | null>>;
};

export type ClassView = { read: true; visits: number; cents: number } | { read: false };
export type ServiceValueView = {
  classes: Record<PriceEvidenceClass, ClassView>;
  withEvidenceVisits: number;
  withEvidenceCents: number;
  missingVisits: number;
  ambiguousVisits: number;
  completedVisits: number;
  unreadClasses: PriceEvidenceClass[];
};

export type ByPractitionerRow = { key: string; label: string; collectedCents: number };

export type VisitFrequency = { one: number; two: number; threePlus: number };

export type OverviewView = {
  currentLabel: string;
  comparisonLabel: string;
  asOfLocal: string;
  timezone: string;
  currentRange: { startLocal: string; lastLocal: string };
  notes: string[];
  partial: boolean;
  clamped: boolean;
  statementsClaim: StatementsClaim;
  filterKind: PractitionerFilter["kind"];
  currency: string | null;
  collected: Figure<{ headlineCents: number; split: CollectedSplit; caveats: CollectedCaveats; change: Change; previousCents: number | null; difference: CollectedDifference | null }>;
  completedVisits: Figure<{ count: number; change: Change }>;
  activeClients: Figure<{ count: number; withoutClient: number; change: Change }>;
  visitsPerClient: Figure<Fact<number>>;
  averagePaid: Figure<AveragePaid>;
  averagePaidChange: Change;
  series: Figure<{ unit: BucketUnit; points: SeriesPoint[] }>;
  previousSeries: Figure<{ unit: BucketUnit; points: SeriesPoint[] }>;
  visitFrequency: Figure<VisitFrequency>;
  byPractitioner: Figure<ByPractitionerRow[]>;
  serviceValue: Figure<ServiceValueView>;
  reconciliation: Figure<ReconciliationLine>;
  returning: Figure<ReturningSplit>;
  interval: Figure<StudioInterval>;
  noNextBooking: Figure<{ count: number }>;
  namedClients: Figure<NamedClients>;
  clientsTable?: Figure<ClientsTable>;
  clientsReconciliation?: Figure<{ clientsPaidCents: number; noClientPaidCents: number; completedVisitsCents: number; differenceCents: number }>;
  beyondUsual: Figure<{ count: number; notEnoughHistory: number }>;
  sources?: Figure<SourcesTable>;
};

type Window = {
  completedVisits: Figure<number>;
  activeClients: Figure<{ count: number; withoutClient: number }>;
  visitsPerClient: Figure<Fact<number>>;
  visitFrequency: Figure<VisitFrequency>;
  collected: Figure<{ headlineCents: number; split: CollectedSplit; caveats: CollectedCaveats }>;
  averagePaid: Figure<AveragePaid>;
  series: Figure<{ unit: BucketUnit; points: SeriesPoint[] }>;
  byPractitioner: Figure<ByPractitionerRow[]>;
  serviceValue: Figure<ServiceValueView>;
  reconciliation: Figure<ReconciliationLine>;
  clientPaid?: Map<string, number | null>;
  noClientPaidCents?: number;
  collectedByAppointment?: Map<string, number>;
};

const unavailable = (reason: ReadFailure): { available: false; reason: ReadFailure } => ({ available: false, reason });
const collectedLines = (lines: ReadonlyArray<{ kind: string; cents: number | null }>) => lines.filter((l) => (COLLECTED_KINDS as readonly string[]).includes(l.kind) && typeof l.cents === "number");

function assemble(args: { appointments: readonly AssembleAppointment[]; money: MoneyRows; currency: string; timezone: string; nowIso: string }): AssembleResult {
  return assembleClientInputs({
    studioCurrency: args.currency,
    timezone: args.timezone,
    nowIso: args.nowIso,
    appointments: args.appointments,
    cardRows: args.money.cardRows,
    settlementRows: args.money.settlementRows,
    legacyFeeRows: args.money.legacyFeeRows,
    serviceNames: new Map(),
    practitionerNames: new Map(),
  });
}

export const SUPPLIED_EVIDENCE_CLASSES: readonly PriceEvidenceClass[] = ["recorded_at_visit"];

function practitionerLabel(id: string | null, byId: ReadonlyMap<string, PractitionerInfo>): string {
  if (id === null) return UNATTRIBUTED_LABEL;
  const p = byId.get(id);
  if (!p || !p.active) return FORMER_TEAM_MEMBER_LABEL;
  return p.displayName && p.displayName.trim() ? p.displayName.trim() : UNNAMED_TEAM_MEMBER_LABEL;
}

function visitFrequency(mine: readonly VisitFact[], w: PeriodWindow): VisitFrequency {
  const perClient = new Map<string, number>();
  for (const v of visitsInWindow(mine, w)) if (v.clientId !== null) perClient.set(v.clientId, (perClient.get(v.clientId) ?? 0) + 1);
  const counts = [...perClient.values()];
  return { one: counts.filter((n) => n === 1).length, two: counts.filter((n) => n === 2).length, threePlus: counts.filter((n) => n >= 3).length };
}

function paidByClient(paid: readonly PaidVisit[], clientOf: ReadonlyMap<string, string | null>): { byClient: Map<string, number | null>; noClientCents: number } {
  const byClient = new Map<string, number | null>();
  let noClientCents = 0;
  for (const p of paid) {
    const c = clientOf.get(p.appointmentId);
    if (c === null || c === undefined) {
      if (p.state !== "unknown") noClientCents += p.paidCents;
      continue;
    }
    if (p.state === "unknown") {
      if (!byClient.has(c)) byClient.set(c, null);
    } else byClient.set(c, (byClient.get(c) ?? 0) + p.paidCents);
  }
  return { byClient, noClientCents };
}

function lifetimePaid(data: WindowData, o: { timezone: string; currency: string; nowIso: string }): Map<string, number | null> | null {
  if (!data.money.ok) return null;
  const r = assemble({ appointments: data.appointments, money: data.money.value, currency: o.currency, timezone: o.timezone, nowIso: o.nowIso });
  const treatment = r.visits.filter((v) => v.eligibility === undefined || v.eligibility === "treatment");
  const paid: PaidVisit[] = treatment.map((v) => {
    const d = classifyVisit(v);
    return { appointmentId: v.appointmentId, state: d.state, paidCents: keptCents(d), refundedCents: d.refundedCents, waivedCents: d.waivedCents, treatment: treatmentMoney(d.lines) };
  });
  return paidByClient(paid, new Map(data.appointments.map((a) => [a.id, a.clientId] as const))).byClient;
}

function computeWindow(data: WindowData, w: PeriodWindow, o: Pick<OverviewInput, "timezone" | "currency" | "nowIso" | "filter" | "practitioners" | "classesRead"> & { unit: BucketUnit }): Window {
  const facts: VisitFact[] = data.appointments.map((a) => ({
    appointmentId: a.id,
    clientId: a.clientId,
    localDate: localDateString(new Date(a.startsAt), o.timezone),
    practitionerId: a.practitionerId,
    status: a.status,
  }));
  const mine = visitsOf(facts, o.filter);
  const completed = completedVisitCount(mine, w);
  const clients = activeClientIds(mine, w).length;
  const base = {
    completedVisits: { available: true, value: completed } as Figure<number>,
    activeClients: { available: true, value: { count: clients, withoutClient: visitsWithoutClient(mine, w) } } as Figure<{ count: number; withoutClient: number }>,
    visitsPerClient: { available: true, value: visitsPerActiveClient(mine, w) } as Figure<Fact<number>>,
    visitFrequency: { available: true, value: visitFrequency(mine, w) } as Figure<VisitFrequency>,
  };
  const money = (reason: ReadFailure) => ({
    collected: unavailable(reason), averagePaid: unavailable(reason), series: unavailable(reason),
    byPractitioner: unavailable(reason), serviceValue: unavailable(reason), reconciliation: unavailable(reason),
  });
  if (o.currency === null) return { ...base, ...money("currency_unknown") };
  if (!data.money.ok) return { ...base, ...money(data.money.reason) };
  const moneyRows = data.money.value;

  const all = assemble({ appointments: data.appointments, money: moneyRows, currency: o.currency, timezone: o.timezone, nowIso: o.nowIso });
  const subset = o.filter.kind === "all" ? data.appointments : data.appointments.filter((a) => matchesPractitioner(a, o.filter));
  const ids = new Set(subset.map((a) => a.id));
  const moneyF: MoneyRows = o.filter.kind === "all" ? moneyRows : {
    cardRows: moneyRows.cardRows.filter((r) => r.appointmentId !== null && ids.has(r.appointmentId)),
    settlementRows: moneyRows.settlementRows.filter((r) => ids.has(r.appointmentId)),
    legacyFeeRows: moneyRows.legacyFeeRows.filter((r) => ids.has(r.appointmentId)),
  };
  const f = o.filter.kind === "all" ? all : assemble({ appointments: subset, money: moneyF, currency: o.currency, timezone: o.timezone, nowIso: o.nowIso });

  const byId = new Map(o.practitioners.map((p) => [p.id, p]));
  const bucketsOk = practitionerBucketsReconcile(all.statement);
  const byPractitioner: Figure<ByPractitionerRow[]> = bucketsOk
    ? { available: true, value: all.statement.byPractitioner.map((b, i) => ({ key: `p${i}`, label: practitionerLabel(b.practitionerId, byId), collectedCents: b.bucket.collectedCents })) }
    : unavailable("not_reconciled");

  const classes = classifyMoney(f);
  const split = splitCollected(f, classes);
  if (!split.ok) return { ...base, ...money("not_reconciled"), byPractitioner };
  const clientsSpend = f.visits.filter((v) => v.eligibility !== "not_completed").reduce((n, v) => n + collectedLines(v.lines).reduce((m, l) => m + (l.cents as number), 0), 0)
    + f.feeItems.reduce((n, it) => n + collectedLines(it.lines).reduce((m, l) => m + (l.cents as number), 0), 0);
  const proof = reconcileWithStatement({
    statement: f.statement,
    overviewCollectedCents: headlineCollected(split.split, "all_money"),
    split: split.split,
    clientsSpendCents: clientsSpend,
    offDocumentCollectedCents: f.offDocumentCollectedCents,
  });
  const filterAgrees = o.filter.kind === "all" || (bucketsOk && collectedForFilter(all.statement, o.filter) === f.statement.all.collectedCents);
  if (!proof.reconciled || !filterAgrees) return { ...base, ...money("not_reconciled"), byPractitioner: bucketsOk ? byPractitioner : unavailable("not_reconciled") };

  const treatment = f.visits.filter((v) => v.eligibility === undefined || v.eligibility === "treatment");
  const paid: PaidVisit[] = treatment.map((v) => {
    const d = classifyVisit(v);
    return { appointmentId: v.appointmentId, state: d.state, paidCents: keptCents(d), refundedCents: d.refundedCents, waivedCents: d.waivedCents, treatment: treatmentMoney(d.lines) };
  });
  const { byClient: clientPaid, noClientCents: noClientPaidCents } = paidByClient(paid, new Map(facts.map((x) => [x.appointmentId, x.clientId] as const)));
  const localDateByAppointment = new Map(facts.filter((x) => ids.has(x.appointmentId)).map((x) => [x.appointmentId, x.localDate]));
  const series = collectionsSeries({ window: w, unit: o.unit, buckets: bucketsOf(w, o.unit).buckets, statement: f.statement, localDateByAppointment, classes });
  const unit = o.unit;

  const readClasses = o.classesRead.filter((c) => SUPPLIED_EVIDENCE_CLASSES.includes(c));
  const pv = treatment.map((v) => ({
    appointmentId: v.appointmentId,
    candidates: readClasses.includes("recorded_at_visit") ? v.feeCandidates.filter((c) => c.source === "settlement_quote").map((c): PriceCandidate => ({ evidence: "recorded_at_visit", cents: c.cents })) : [],
  }));
  const sv = serviceValue(pv);
  const resolved = resolveVisits(pv);
  const unread = PRICE_EVIDENCE_CLASSES.filter((c) => !readClasses.includes(c));
  const classView = Object.fromEntries(PRICE_EVIDENCE_CLASSES.map((c) => [c, readClasses.includes(c) ? { read: true, visits: sv.subtotals[c].visits, cents: sv.subtotals[c].cents } : { read: false }])) as Record<PriceEvidenceClass, ClassView>;
  const serviceValueView: ServiceValueView = {
    classes: classView,
    withEvidenceVisits: sv.withEvidenceVisits,
    withEvidenceCents: sv.withEvidenceCents,
    missingVisits: sv.missingVisits,
    ambiguousVisits: sv.missingByReason.ambiguous,
    completedVisits: sv.completedVisits,
    unreadClasses: unread,
  };
  const money7: CompletedVisitMoney[] = treatment.map((v) => {
    const r = resolved.get(v.appointmentId);
    const lines = collectedLines(v.lines);
    return { appointmentId: v.appointmentId, priceCents: r && r.state === "evidence" ? r.cents : null, collectedCents: lines.reduce((n, l) => n + (l.cents as number), 0), collectedRows: lines.length };
  });
  const line = serviceValueToCollected(money7, split.split);
  const collectedByAppointment = new Map<string, number>();
  for (const v of f.statement.visits) {
    const cents = collectedLines(v.lines).reduce((n, l) => n + (l.cents as number), 0);
    if (cents !== 0) collectedByAppointment.set(v.appointmentId, (collectedByAppointment.get(v.appointmentId) ?? 0) + cents);
  }
  const noEvidence = readClasses.length === 0;

  return {
    ...base,
    collected: { available: true, value: { headlineCents: headlineCollected(split.split), split: split.split, caveats: collectedCaveats(f.statement) } },
    clientPaid,
    noClientPaidCents,
    collectedByAppointment,
    averagePaid: { available: true, value: averagePaidPerVisit(paid) },
    series: series.ok ? { available: true, value: { unit, points: series.points } } : unavailable("not_reconciled"),
    byPractitioner,
    serviceValue: noEvidence ? unavailable("no_evidence_read") : { available: true, value: serviceValueView },
    reconciliation: noEvidence ? unavailable("no_evidence_read") : line.ok ? { available: true, value: line.line } : unavailable("not_reconciled"),
  };
}

const FACTS_CACHE = new WeakMap<readonly AssembleAppointment[], Map<string, VisitFact[]>>();
const factsOf = (rows: readonly AssembleAppointment[], timezone: string): VisitFact[] => {
  let byZone = FACTS_CACHE.get(rows);
  if (!byZone) FACTS_CACHE.set(rows, (byZone = new Map()));
  let facts = byZone.get(timezone);
  if (!facts) {
    facts = rows.map((a) => ({ appointmentId: a.id, clientId: a.clientId, localDate: localDateString(new Date(a.startsAt), timezone), practitionerId: a.practitionerId, status: a.status }));
    byZone.set(timezone, facts);
  }
  return facts;
};

function historyFigures(input: OverviewInput, currentData: WindowData): Pick<OverviewView, "returning" | "interval" | "noNextBooking" | "beyondUsual"> {
  const w = input.period.current;
  const tz = input.timezone;
  const todayLocal = localDateString(new Date(input.nowIso), tz);
  const failedHistory = input.history.ok ? null : unavailable(input.history.reason);
  const failedFollow = input.followThrough.ok ? null : unavailable(input.followThrough.reason);

  let returning: Figure<ReturningSplit> = failedHistory ?? unavailable("read_failed");
  let interval: Figure<StudioInterval> = failedHistory ?? unavailable("read_failed");
  if (input.history.ok) {
    const all = [...factsOf(input.history.value.appointments, tz), ...factsOf(currentData.appointments, tz)];
    const completedAll = visitsOf(all);
    const seen = new Set(activeClientIds(visitsOf(all, input.filter), w));
    returning = { available: true, value: splitReturning([...completedAll.filter((v) => v.clientId !== null && seen.has(v.clientId))], w) };
    const before = new Set(completedAll.filter((v) => v.clientId !== null && v.localDate < w.startLocal).map((v) => v.clientId as string));
    const returningIds = new Set([...seen].filter((id) => before.has(id)));
    const histories = clientHistories(visitsOf(all, input.filter).filter((v) => v.clientId !== null && returningIds.has(v.clientId)), w.lastLocal);
    interval = { available: true, value: studioInterval(histories) };
  }

  let next: Figure<{ count: number }> = failedFollow ?? unavailable("read_failed");
  let beyond: Figure<{ count: number; notEnoughHistory: number }> = failedFollow ?? unavailable("read_failed");
  if (input.followThrough.ok) {
    const seenFacts = visitsOf(factsOf(input.followThrough.value.past, tz), input.filter);
    const nowMs = new Date(input.nowIso).getTime();
    const future = new Set(input.followThrough.value.future.filter((a) => a.status === "confirmed" && new Date(a.startsAt).getTime() > nowMs).map((a) => a.clientId));
    next = { available: true, value: { count: noNextBooking({ visits: seenFacts, clientsWithFutureBooking: future, todayLocal }).length } };
    const everyone = visitsOf(factsOf(input.followThrough.value.past, tz));
    const counted = new Set(seenFacts.flatMap((v) => (v.clientId === null ? [] : [v.clientId])));
    const histories = clientHistories(everyone.filter((v) => v.clientId !== null && counted.has(v.clientId)), todayLocal);
    const b = beyondUsualInterval({ histories, clientsWithFutureBooking: future, todayLocal });
    beyond = { available: true, value: { count: b.clientIds.length, notEnoughHistory: b.notEnoughHistory.length } };
  }
  return { returning, interval, noNextBooking: next, beyondUsual: beyond };
}

export function candidateClientIds(
  input: Pick<OverviewInput, "timezone" | "filter" | "period"> & { current: FigureRead<HistoryData> },
): string[] {
  if (!input.current.ok) return [];
  return activeClientIds(visitsOf(factsOf(input.current.value.appointments, input.timezone), input.filter), input.period.current);
}

function namedClientsFigure(input: OverviewInput, cur: Window): Figure<NamedClients> {
  if (!input.current.ok) return unavailable(input.current.reason);
  const w = input.period.current;
  const tz = input.timezone;
  const currentFacts = factsOf(input.current.value.appointments, tz);
  const perClient = new Map<string, number>();
  for (const v of visitsInWindow(visitsOf(currentFacts, input.filter), w)) if (v.clientId !== null) perClient.set(v.clientId, (perClient.get(v.clientId) ?? 0) + 1);

  const gaps = new Map<string, number | null>();
  let historyFailure: ReadFailure | null = null;
  if (input.history.ok) {
    const all = [...factsOf(input.history.value.appointments, tz), ...currentFacts];
    const histories = clientHistories(visitsOf(all, input.filter).filter((v) => v.clientId !== null && perClient.has(v.clientId)), w.lastLocal);
    for (const [id, h] of histories) gaps.set(id, h.averageGapDays.known ? h.averageGapDays.value : null);
  } else historyFailure = input.history.reason;

  const moneyFailure: ReadFailure | null = cur.clientPaid ? null : cur.collected.available ? "read_failed" : cur.collected.reason;
  const figures: ClientFigure[] = [...perClient].map(([clientId, periodVisits]) => ({ clientId, periodVisits, periodPaidCents: cur.clientPaid?.get(clientId) ?? null, averageGapDays: gaps.get(clientId) ?? null }));
  return rankNamedClients({ figures, seen: perClient.size, lookup: input.names ?? { ok: false }, moneyFailure, historyFailure });
}

type ClientInput = Pick<OverviewInput, "period" | "timezone" | "nowIso" | "currency" | "filter" | "history" | "followThrough" | "names">;

function clientTableInputs(input: ClientInput, current: WindowData, cur: Window, lifetimeHistory?: FigureRead<WindowData>) {
  const w = input.period.current;
  const tz = input.timezone;
  const todayLocal = localDateString(new Date(input.nowIso), tz);
  const currentFacts = factsOf(current.appointments, tz);
  const perClient = new Map<string, number>();
  for (const v of visitsInWindow(visitsOf(currentFacts, input.filter), w)) if (v.clientId !== null) perClient.set(v.clientId, (perClient.get(v.clientId) ?? 0) + 1);

  const historyFacts = input.history.ok ? factsOf(input.history.value.appointments, tz) : null;
  const allFacts = historyFacts ? [...historyFacts, ...currentFacts] : currentFacts;
  const filtered = clientHistories(visitsOf(allFacts, input.filter).filter((v) => v.clientId !== null && perClient.has(v.clientId)), w.lastLocal);
  const everyone = clientHistories(visitsOf(allFacts).filter((v) => v.clientId !== null && perClient.has(v.clientId)), w.lastLocal);

  let future: Set<string> | null = null;
  let beyond: Set<string> | null = null;
  if (input.followThrough.ok) {
    const nowMs = new Date(input.nowIso).getTime();
    future = new Set(input.followThrough.value.future.filter((a) => a.status === "confirmed" && new Date(a.startsAt).getTime() > nowMs).map((a) => a.clientId));
    const past = visitsOf(factsOf(input.followThrough.value.past, tz));
    beyond = new Set(beyondUsualInterval({ histories: clientHistories(past.filter((v) => v.clientId !== null && perClient.has(v.clientId)), todayLocal), clientsWithFutureBooking: future, todayLocal }).clientIds);
  }

  let lifetime: Map<string, number | null> | null = null;
  let lifetimeFailure: ReadFailure | null = null;
  if (input.currency === null) lifetimeFailure = "currency_unknown";
  else if (lifetimeHistory && !lifetimeHistory.ok) lifetimeFailure = lifetimeHistory.reason;
  else if (lifetimeHistory) {
    const before = lifetimePaid(lifetimeHistory.value, { timezone: tz, currency: input.currency, nowIso: input.nowIso });
    const now = lifetimePaid(current, { timezone: tz, currency: input.currency, nowIso: input.nowIso });
    if (!before || !now) lifetimeFailure = "read_failed";
    else {
      lifetime = new Map();
      for (const id of perClient.keys()) {
        const a = before.get(id);
        const b = now.get(id);
        lifetime.set(id, a === undefined && b === undefined ? null : (a ?? null) === null && (b ?? null) === null ? null : (a ?? 0) + (b ?? 0));
      }
    }
  }

  const figures: ClientTableFigure[] = [...perClient].map(([clientId, periodVisits]) => ({
    clientId,
    periodVisits,
    periodPaidCents: cur.clientPaid?.get(clientId) ?? null,
    lifetimePaidCents: lifetime?.get(clientId) ?? null,
    averageGapDays: (() => { const g = filtered.get(clientId)?.averageGapDays; return g && g.known ? g.value : null; })(),
    lastVisitDate: filtered.get(clientId)?.lastVisitDate ?? null,
    firstVisitDate: everyone.get(clientId)?.visitDates[0] ?? null,
    hasNextBooking: future ? future.has(clientId) : null,
    beyondUsual: beyond ? beyond.has(clientId) : null,
  }));
  return {
    figures,
    lookup: input.names ?? { ok: false as const },
    lifetimeFailure,
    historyFailure: input.history.ok ? null : input.history.reason,
    periodMoneyFailure: cur.clientPaid ? null : cur.collected.available ? "read_failed" as const : cur.collected.reason,
  };
}

function clientsReconciliation(cur: Window, table: Figure<ClientsTotals>): NonNullable<OverviewView["clientsReconciliation"]> {
  return table.available && cur.clientPaid !== undefined && cur.collected.available && table.value.paidAcrossSeenCents !== null
    ? reconcileClientsMoney({ clientsPaidCents: table.value.paidAcrossSeenCents, noClientPaidCents: cur.noClientPaidCents ?? 0, completedVisitsCents: cur.collected.value.split.completedVisitsCents })
    : unavailable(cur.collected.available ? "read_failed" : cur.collected.reason);
}

export type AnalyticsCsvView = Pick<OverviewView, "currentLabel" | "currentRange" | "filterKind" | "timezone" | "currency" | "clientsReconciliation" | "sources"> & {
  activeClients: Figure<{ count: number }>;
  clientsTable?: Figure<ClientsTotals>;
};

type AnalyticsCsvInput = Omit<OverviewInput, "comparison" | "clients" | "names" | "sources"> & (
  | { chip: ClientChip; names: NameLookup }
  | { sources: NonNullable<OverviewInput["sources"]> }
);

export function buildAnalyticsCsvView(input: AnalyticsCsvInput): AnalyticsCsvView {
  const w = input.period.current;
  const header = {
    timezone: input.timezone,
    currentLabel: input.period.currentLabel,
    currentRange: { startLocal: w.startLocal, lastLocal: w.lastLocal },
    filterKind: input.filter.kind,
    currency: input.currency,
  };
  if (!input.current.ok) {
    const failed = unavailable(input.current.reason);
    return "sources" in input
      ? { ...header, activeClients: failed, sources: failed }
      : { ...header, activeClients: failed, clientsTable: failed, clientsReconciliation: failed };
  }
  const cur = computeWindow(input.current.value, w, { ...input, unit: bucketUnit(w) });
  if ("sources" in input) return { ...header, activeClients: cur.activeClients, sources: sourcesFigure(input, cur, input.sources) };
  const table = clientsTableTotals({ ...clientTableInputs(input, input.current.value, cur), chip: input.chip });
  return { ...header, activeClients: cur.activeClients, clientsTable: table, clientsReconciliation: clientsReconciliation(cur, table) };
}

function sourcesFigure(
  input: Pick<OverviewInput, "current" | "history" | "timezone" | "period" | "filter">,
  cur: Window,
  read: NonNullable<OverviewInput["sources"]>,
): Figure<SourcesTable> {
  if (!input.current.ok) return unavailable(input.current.reason);
  if (!read.ok) return unavailable(read.reason);
  const tz = input.timezone;
  const facts = factsOf(input.current.value.appointments, tz);
  const startsAt = new Map(input.current.value.appointments.map((a) => [a.id, a.startsAt] as const));
  return buildSourcesTable({
    window: input.period.current,
    filter: input.filter,
    current: facts.map((f) => ({ ...f, startsAt: startsAt.get(f.appointmentId) as string })),
    history: input.history.ok ? { ok: true, facts: factsOf(input.history.value.appointments, tz) } : { ok: false, reason: input.history.reason },
    sourceOf: read.value,
    money: cur.collected.available && cur.collectedByAppointment
      ? { ok: true, byAppointment: cur.collectedByAppointment, totalCents: cur.collected.value.headlineCents }
      : { ok: false, reason: cur.collected.available ? "read_failed" : cur.collected.reason },
  });
}

const numberOf = <T,>(f: Figure<T>, pick: (v: T) => number): number | null => (f.available ? pick(f.value) : null);

export function buildOverview(input: OverviewInput): OverviewView {
  const common = { timezone: input.timezone, currency: input.currency, nowIso: input.nowIso, filter: input.filter, practitioners: input.practitioners, classesRead: input.classesRead, unit: bucketUnit(input.period.current) };
  const cur = input.current.ok ? computeWindow(input.current.value, input.period.current, common) : null;
  const prev = input.comparison.ok ? computeWindow(input.comparison.value, input.period.comparison, common) : null;
  const fail = (read: FigureRead<WindowData>): ReadFailure => (read.ok ? "read_failed" : read.reason);
  const curFail = unavailable(fail(input.current));
  const changeOf = (now: number | null, before: number | null, comparisonRead: boolean): Change => (comparisonRead ? percentChange(now, before) : { kind: "unavailable" });

  const view: OverviewView = {
    asOfLocal: localDateString(new Date(input.nowIso), input.timezone),
    timezone: input.timezone,
    currentLabel: input.period.currentLabel,
    comparisonLabel: input.period.comparisonLabel,
    currentRange: { startLocal: input.period.current.startLocal, lastLocal: input.period.current.lastLocal },
    notes: input.period.notes,
    partial: input.period.partial,
    clamped: input.period.clamped,
    statementsClaim: statementsClaim(input.period.current),
    filterKind: input.filter.kind,
    currency: input.currency,
    collected: curFail, completedVisits: curFail, activeClients: curFail, visitsPerClient: curFail, averagePaid: curFail, averagePaidChange: { kind: "unavailable" },
    series: curFail, previousSeries: curFail, visitFrequency: curFail, byPractitioner: curFail, serviceValue: curFail, reconciliation: curFail,
    returning: curFail, interval: curFail, noNextBooking: curFail, beyondUsual: curFail, namedClients: curFail,
  };
  if (!cur) {
    if (input.clients) {
      view.clientsTable = curFail;
      view.clientsReconciliation = curFail;
    }
    if (input.sources) view.sources = curFail;
    return view;
  }
  const cmp = prev !== null;
  view.completedVisits = cur.completedVisits.available
    ? { available: true, value: { count: cur.completedVisits.value, change: changeOf(cur.completedVisits.value, prev ? numberOf(prev.completedVisits, (v) => v) : null, cmp) } }
    : cur.completedVisits;
  view.activeClients = cur.activeClients.available
    ? { available: true, value: { ...cur.activeClients.value, change: changeOf(cur.activeClients.value.count, prev ? numberOf(prev.activeClients, (v) => v.count) : null, cmp) } }
    : cur.activeClients;
  view.visitsPerClient = cur.visitsPerClient;
  view.collected = cur.collected.available
    ? { available: true, value: { ...cur.collected.value, change: changeOf(cur.collected.value.headlineCents, prev ? numberOf(prev.collected, (v) => v.headlineCents) : null, cmp), previousCents: prev ? numberOf(prev.collected, (v) => v.headlineCents) : null, difference: collectedDifference(cur.collected.value.headlineCents, prev ? numberOf(prev.collected, (v) => v.headlineCents) : null) } }
    : cur.collected;
  view.averagePaid = cur.averagePaid;
  const avg = (w: Window | null): number | null => (w && w.averagePaid.available && w.averagePaid.value.averageCents.known ? w.averagePaid.value.averageCents.value : null);
  view.averagePaidChange = changeOf(avg(cur), avg(prev), cmp);
  view.series = cur.series;
  view.previousSeries = prev ? prev.series : unavailable(fail(input.comparison));
  view.visitFrequency = cur.visitFrequency;
  view.byPractitioner = cur.byPractitioner;
  view.serviceValue = cur.serviceValue;
  view.reconciliation = cur.reconciliation;
  if (input.current.ok) Object.assign(view, historyFigures(input, input.current.value));
  view.namedClients = namedClientsFigure(input, cur);
  if (input.clients && input.current.ok) {
    const { sort, chip, page, lifetimeHistory } = input.clients;
    view.clientsTable = rankClientsTable({ ...clientTableInputs(input, input.current.value, cur, lifetimeHistory), sort, chip, page });
    view.clientsReconciliation = clientsReconciliation(cur, view.clientsTable);
  }
  if (input.sources) view.sources = sourcesFigure(input, cur, input.sources);
  return view;
}
