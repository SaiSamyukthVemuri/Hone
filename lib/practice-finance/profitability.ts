import { categoryFor, type CategorySet } from "./categories";
import { expenseParts, isLive, type PracticeExpense } from "./expense";
import { addDaysIso, monthSegments, isWholeMonths, type Period } from "./period";
import type { PnlColumn } from "./profit-and-loss";
import { isPaidVisit, type RevenueEntry, type RevenueTotals } from "./revenue";

export type EntryMode = "thermo" | "blend" | "galv";

export type AppointmentFact = {
  readonly id: string;
  readonly localDate: string;
  readonly status: "completed" | "cancelled" | "no_show" | "confirmed";
  readonly practitionerId: string | null;
  readonly practitioner: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly createdAt: string;
  readonly cancelledAt: string | null;
  readonly treatments: ReadonlyArray<{ readonly mode: EntryMode; readonly modality: string | null }>;
  readonly feeChargedCents: number;
};

export type ActivityBook = { readonly status: "available"; readonly appointments: readonly AppointmentFact[] } | { readonly status: "unavailable"; readonly reason: string };

export type Basis = "actual" | "estimate" | "assumption";
export type Metric<T> = { readonly value: T | null; readonly basis: Basis; readonly unavailable: string | null; readonly explain: string };

export type ModalityKey = "thermolysis" | "blend" | "galvanic" | "mixed" | "not_recorded" | "fees";
export const MODALITY_LABEL: Record<ModalityKey, string> = {
  thermolysis: "Thermolysis",
  blend: "Blend",
  galvanic: "Galvanic",
  mixed: "More than one modality",
  not_recorded: "Modality not recorded",
  fees: "Cancellation and no-show fees",
};

export const practitionerKey = (e: { readonly practitionerId?: string | null; readonly practitioner: string }) => e.practitionerId ?? `name:${e.practitioner}`;

export function entryModality(e: RevenueEntry, facts: ReadonlyMap<string, AppointmentFact> | null): { key: ModalityKey; multiplex: boolean } {
  if (e.feeOnly) return { key: "fees", multiplex: false };
  return modalityOf(facts && e.appointmentId ? facts.get(e.appointmentId) : undefined);
}
export type RankRow = { readonly key: string; readonly label: string; readonly cents: number; readonly visits: number; readonly minutes: number | null; readonly multiplexCents?: number };

export type Assumptions = { readonly reservePercent: number; readonly lateCancelHours: number };
export const DEFAULT_ASSUMPTIONS: Assumptions = { reservePercent: 5, lateCancelHours: 48 };

export type Profitability = {
  readonly taxSeparated: boolean;
  readonly revenuePerTreatmentHour: Metric<number>;
  readonly profitPerBillableHour: Metric<number>;
  readonly consumablesPerAppointment: Metric<number>;
  readonly byModality: Metric<readonly RankRow[]>;
  readonly byPractitioner: Metric<readonly RankRow[]>;
  readonly breakEven: Metric<{ visitsNeeded: number; visitsActual: number; fixedCents: number; contributionPerVisitCents: number; months: number | null }>;
  readonly equipment: Metric<{ purchasesCents: number; items: ReadonlyArray<{ date: string; label: string; cents: number }>; surplusSinceFirstCents: number | null; firstDate: string | null; reserveCents: number | null; reservePercent: number }>;
  readonly cancellations: Metric<CancellationSummary & { lostEstimateCents: number }>;
};

const perHour = (cents: number, minutes: number) => Math.round((cents * 60) / minutes);

// Constraint: Multiplex is a Thermolysis modality; a visit with more than one mode is counted once, as mixed.
export function modalityOf(a: AppointmentFact | undefined): { key: ModalityKey; multiplex: boolean } {
  if (!a || a.treatments.length === 0) return { key: "not_recorded", multiplex: false };
  const modes = new Set(a.treatments.map((t) => t.mode));
  const multiplex = a.treatments.some((t) => t.mode === "thermo" && (t.modality ?? "").toLowerCase() === "multiplex");
  if (modes.size > 1) return { key: "mixed", multiplex };
  const only = [...modes][0];
  return { key: only === "thermo" ? "thermolysis" : only === "blend" ? "blend" : "galvanic", multiplex };
}

const hours = (startIso: string, endIso: string) => (Date.parse(endIso) - Date.parse(startIso)) / 3_600_000;

type Span = readonly [number, number];
const MINUTE = 60_000;

function union(spans: readonly Span[]): Span[] {
  const sorted = spans.filter(([a, b]) => b > a).slice().sort((x, y) => x[0] - y[0]);
  const out: Array<[number, number]> = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]);
  }
  return out;
}
function subtract(from: readonly Span[], take: readonly Span[]): Span[] {
  let rest: Span[] = union(from);
  if (rest.length === 0) return rest;
  for (const [a, b] of union(take)) {
    if (rest.length === 0 || a >= rest[rest.length - 1][1]) break;
    if (b <= rest[0][0]) continue;
    rest = rest.flatMap(([x, y]): Span[] => (b <= x || a >= y ? [[x, y]] : [...(a > x ? [[x, a] as Span] : []), ...(b < y ? [[b, y] as Span] : [])]));
  }
  return rest;
}
function intersect(a: readonly Span[], b: readonly Span[]): Span[] {
  return subtract(a, subtract(a, b));
}
const length = (spans: readonly Span[]) => spans.reduce((n, [a, b]) => n + (b - a), 0);
const span = (x: { startsAt: string; endsAt: string }): Span => [Date.parse(x.startsAt), Date.parse(x.endsAt)];

type CompletedVisit = { id: string; createdAt: number; time: Span };
type ReplacementGroup = { since: number; visits: CompletedVisit[] };

const replacementStart = (a: AppointmentFact) => Date.parse(a.cancelledAt ?? a.startsAt);

function completedByPractitioner(appointments: readonly AppointmentFact[], slots: readonly AppointmentFact[]) {
  const groups = new Map<string, ReplacementGroup>();
  for (const slot of slots) {
    if (slot.practitionerId === null) continue;
    const since = replacementStart(slot);
    if (!Number.isFinite(since)) continue;
    const group = groups.get(slot.practitionerId);
    if (group) group.since = Math.min(group.since, since);
    else groups.set(slot.practitionerId, { since, visits: [] });
  }
  for (const a of appointments) {
    if (a.status !== "completed" || a.practitionerId === null) continue;
    const group = groups.get(a.practitionerId);
    if (!group) continue;
    const createdAt = Date.parse(a.createdAt);
    if (createdAt >= group.since) group.visits.push({ id: a.id, createdAt, time: span(a) });
  }
  return groups;
}

export type CancellationSummary = {
  readonly noShows: number;
  readonly lateCancels: number;
  readonly earlyCancels: number;
  readonly refilled: number;
  readonly partlyRefilled: number;
  readonly unfilled: number;
  readonly bookedMinutes: number;
  readonly recoveredMinutes: number;
  readonly unrecoveredMinutes: number;
  readonly feesCollectedCents: number;
  readonly feesOnCountedCents: number;
  readonly feesChargedCents: number;
  readonly feesSource: "statements" | "charges";
  readonly feesMatch: boolean;
};

// Constraint: recovery is measured in minutes; each cancelled minute and each replacement minute counts once.
export function cancellationFacts(appointments: readonly AppointmentFact[], period: Period, lateCancelHours: number, statementFees?: ReadonlyMap<string, number> | null): CancellationSummary {
  let noShows = 0, lateCancels = 0, earlyCancels = 0, refilled = 0, partly = 0, unfilled = 0, booked = 0, recovered = 0;
  let feesStatements = 0, feesCharged = 0, feesOnCounted = 0;
  const lost = new Map<string, Span[]>();
  const used = new Map<string, Span[]>();
  let completed: Map<string, ReplacementGroup> | undefined;
  const slots = appointments
    .filter((a) => (a.status === "no_show" || a.status === "cancelled") && a.localDate >= period.start && a.localDate <= period.end)
    .slice().sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));
  for (const a of slots) {
    const fee = statementFees ? statementFees.get(a.id) ?? 0 : a.feeChargedCents;
    feesStatements += statementFees ? statementFees.get(a.id) ?? 0 : 0;
    feesCharged += a.feeChargedCents;
    const late = a.status === "no_show" || (a.cancelledAt !== null && hours(a.cancelledAt, a.startsAt) < lateCancelHours);
    if (!late) { earlyCancels++; continue; }
    if (a.status === "no_show") noShows++; else lateCancels++;
    feesOnCounted += fee;
    const who = a.practitionerId ?? `unassigned:${a.id}`;
    const slot = span(a);
    const own = subtract([slot], lost.get(who) ?? []);
    lost.set(who, union([...(lost.get(who) ?? []), ...own]));
    const ownMinutes = length(own) / MINUTE;
    booked += ownMinutes;
    if (ownMinutes === 0) continue;
    completed ??= completedByPractitioner(appointments, slots);
    const since = replacementStart(a);
    const visits = a.practitionerId === null ? [] : completed.get(a.practitionerId)?.visits ?? [];
    const replacements = visits
      .filter((v) => v.id !== a.id && v.createdAt >= since && Math.max(v.time[0], slot[0]) < Math.min(v.time[1], slot[1]))
      .map((v) => v.time);
    const got = subtract(intersect(own, replacements), used.get(who) ?? []);
    used.set(who, union([...(used.get(who) ?? []), ...got]));
    const gotMinutes = length(got) / MINUTE;
    recovered += gotMinutes;
    if (gotMinutes >= ownMinutes) refilled++; else if (gotMinutes > 0) partly++; else unfilled++;
  }
  const feesCollected = statementFees ? feesStatements : feesCharged;
  return {
    noShows, lateCancels, earlyCancels, refilled, partlyRefilled: partly, unfilled,
    bookedMinutes: Math.round(booked), recoveredMinutes: Math.round(recovered), unrecoveredMinutes: Math.round(booked - recovered),
    feesCollectedCents: feesCollected, feesOnCountedCents: feesOnCounted, feesChargedCents: feesCharged,
    feesSource: statementFees ? "statements" : "charges", feesMatch: !statementFees || feesStatements === feesCharged,
  };
}

type ProfitabilityInput = {
  period: Period;
  column: PnlColumn;
  revenue: RevenueTotals;
  entries: readonly RevenueEntry[];
  expenses: readonly PracticeExpense[];
  currency: string;
  categories: CategorySet;
  activity: ActivityBook;
  sinceFirstEquipment: (start: string) => PnlColumn | null;
  entriesComplete?: boolean;
};

export function buildProfitability(input: ProfitabilityInput & { assumptions?: Assumptions }): Profitability {
  const { lateCancelHours, reservePercent } = input.assumptions ?? DEFAULT_ASSUMPTIONS;
  return prepareProfitability(input, lateCancelHours)(reservePercent);
}

export function prepareProfitability(input: ProfitabilityInput, lateCancelHours: number): (reservePercent: number) => Profitability {
  const { column: c, revenue, period, categories: set } = input;
  const taxSeparated = revenue.taxCollectedCents !== null;
  const feeEntries = input.entries.filter((e) => e.feeOnly);
  const feeNet = feeEntries.reduce((a, e) => a + e.netCollectedCents - (taxSeparated ? e.taxCollectedCents ?? 0 : 0), 0);
  const treatmentNet = revenue.netCollectedCents - (revenue.taxCollectedCents ?? 0) - feeNet;
  const minutes = revenue.treatmentMinutes;
  const visits = revenue.visits;
  const taxNote = taxSeparated ? "" : " Sales tax is not separated on every payment yet, so these amounts include any tax collected.";
  const missingEntries = input.entriesComplete === false ? "Individual payment details are unavailable for part of this period." : null;
  const noMinutes = missingEntries ?? (minutes === null ? "Treatment time isn't recorded on every paid visit in this period." : minutes === 0 ? "No treatment time recorded in this period." : null);

  const cur = input.currency.toUpperCase();
  let consumables = 0;
  const gear: Array<{ date: string; label: string; cents: number }> = [];
  for (const e of input.expenses) {
    if (!isLive(e) || e.currency.toUpperCase() !== cur) continue;
    for (const part of expenseParts(e, set)) {
      if (part.kind === "equipment" && e.incurredOn <= period.end) gear.push({ date: e.incurredOn, label: e.description ?? e.vendor ?? categoryFor(part.categoryKey, set).label, cents: part.costCents });
      if (e.incurredOn < period.start || e.incurredOn > period.end) continue;
      if (part.kind === "operating" && categoryFor(part.categoryKey, set).consumable) consumables += part.costCents;
    }
  }
  gear.sort((a, b) => a.date.localeCompare(b.date));

  const facts = input.activity.status === "available" ? new Map(input.activity.appointments.map((a) => [a.id, a])) : null;
  const modal = new Map<ModalityKey, { cents: number; visits: number; minutes: number | null; multiplexCents: number }>();
  const people = new Map<string, { label: string; cents: number; visits: number; minutes: number | null }>();
  for (const e of input.entries) {
    const amount = e.netCollectedCents - (taxSeparated ? e.taxCollectedCents ?? 0 : 0);
    const counts = isPaidVisit(e) ? 1 : 0;
    const m = entryModality(e, facts);
    const row = modal.get(m.key) ?? { cents: 0, visits: 0, minutes: 0, multiplexCents: 0 };
    row.cents += amount; row.visits += counts;
    if (counts && row.minutes !== null) row.minutes = e.treatmentMinutes === null ? null : row.minutes + e.treatmentMinutes;
    if (m.multiplex) row.multiplexCents += amount;
    modal.set(m.key, row);
    const key = practitionerKey(e);
    const p = people.get(key) ?? { label: e.practitioner, cents: 0, visits: 0, minutes: 0 };
    p.cents += amount; p.visits += counts;
    if (counts && p.minutes !== null) p.minutes = e.treatmentMinutes === null ? null : p.minutes + e.treatmentMinutes;
    people.set(key, p);
  }
  const variable = consumables + c.processingFeesCents;
  const fixed = c.operatingTotalCents - consumables;
  const contribution = visits > 0 ? Math.floor((treatmentNet - variable) / visits) : 0;
  const statementFees = new Map<string, number>();
  for (const e of input.entries) if (e.appointmentId) statementFees.set(e.appointmentId, (statementFees.get(e.appointmentId) ?? 0) + e.netCollectedCents - (taxSeparated ? e.taxCollectedCents ?? 0 : 0));
  const months = isWholeMonths(period) ? monthSegments(period).length : null;

  const first = gear[0]?.date ?? null;
  const since = first ? input.sinceFirstEquipment(first) : null;
  const gearTotal = gear.reduce((a, g) => a + g.cents, 0);

  const canc = input.activity.status === "available" ? cancellationFacts(input.activity.appointments, period, lateCancelHours, input.entriesComplete === false ? null : statementFees) : null;
  const perMinute = minutes && minutes > 0 ? (treatmentNet - variable) / minutes : null;
  const lost = !missingEntries && canc && perMinute !== null ? Math.max(0, Math.round(canc.unrecoveredMinutes * perMinute) - canc.feesOnCountedCents) : null;

  const metrics: Omit<Profitability, "equipment" | "cancellations"> = {
    taxSeparated,
    revenuePerTreatmentHour: {
      value: noMinutes ? null : perHour(treatmentNet, minutes!), basis: "actual", unavailable: noMinutes,
      explain: `Hone Statement payments for treatments in this period, after refunds, divided by the treatment time recorded on those visits. Cancellation and no-show fees are left out because no treatment took place. Waived and fully refunded visits are left out too.${taxNote}`,
    },
    profitPerBillableHour: {
      value: noMinutes ? null : perHour(c.bottomLineCents, minutes!), basis: "actual", unavailable: noMinutes,
      explain: `${taxSeparated ? "Estimated operating profit" : "Cash surplus"} for the period (money in, less operating costs and processing fees) divided by the treatment hours of paid visits. Equipment purchases and refundable deposits are left out.${c.externalIncomeCents ? " It includes income you recorded outside Hone." : ""}${taxNote}`,
    },
    consumablesPerAppointment: {
      value: !missingEntries && visits > 0 ? Math.round(consumables / visits) : null, basis: "estimate", unavailable: missingEntries ?? (visits > 0 ? null : "No paid visits in this period."),
      explain: "What you bought in consumable categories in this period, divided by paid visits. Waived and fully refunded visits are not paid visits. It shows purchases, not what was actually used, so a bulk order makes one month look high. Choose which categories count as consumables in Categories.",
    },
    byModality: {
      value: facts && !missingEntries ? [...modal.entries()].map(([k, r]) => ({ key: k, label: MODALITY_LABEL[k], cents: r.cents, visits: r.visits, minutes: r.minutes, ...(k === "thermolysis" && r.multiplexCents ? { multiplexCents: r.multiplexCents } : {}) })).sort((a, b) => b.cents - a.cents) : null,
      basis: "actual", unavailable: missingEntries ?? (input.activity.status === "unavailable" ? input.activity.reason : null),
      explain: "Each paid visit is counted once, under the modality recorded in its treatment entries. MultiPlex is part of Thermolysis. A visit with entries in more than one mode is shown as more than one modality, not split or counted twice.",
    },
    byPractitioner: {
      value: missingEntries ? null : [...people.entries()].map(([key, r]) => ({ key, label: r.label, cents: r.cents, visits: r.visits, minutes: r.minutes })).sort((a, b) => b.cents - a.cents), basis: "actual", unavailable: missingEntries,
      explain: "Hone Statement payments after refunds, by the practitioner on the visit, matched by their Hone account so two people with the same name stay separate. Cancellation fees count toward the practitioner on the booking.",
    },
    breakEven: {
      value: !missingEntries && visits > 0 && contribution > 0 ? { visitsNeeded: Math.ceil(fixed / contribution), visitsActual: visits, fixedCents: fixed, contributionPerVisitCents: contribution, months } : null,
      basis: "estimate", unavailable: missingEntries ?? (visits === 0 ? "No paid visits in this period." : contribution <= 0 ? "Each visit doesn't cover its supplies and fees yet, so there is no break-even point." : null),
      explain: "Fixed costs are your operating expenses except consumables. Each visit leaves its average payment less average consumables and processing fees. Break-even is fixed costs divided by that amount, rounded up. Unpaid owner time, missing receipts or unseparated tax change it.",
    },
  };
  const cancellations: Profitability["cancellations"] = {
    value: canc && lost !== null ? { ...canc, lostEstimateCents: lost } : null,
    basis: "estimate", unavailable: !canc ? (input.activity.status === "unavailable" ? input.activity.reason : "Appointments aren't available.") : lost === null ? noMinutes : null,
    explain: `Counts come from your appointments. A cancellation counts when it came less than ${lateCancelHours} hours before the start. Recovered time is the minutes of the cancelled booking covered by completed visits with the same practitioner that were booked after the cancellation (after the start, for a no-show). A short visit only recovers its own minutes, and each minute is counted once even when bookings overlap. The estimate is the minutes not recovered, valued at your average earnings per treatment minute after supplies and processing fees, less the fees collected on those bookings. Fees come from Statements, after refunds.`,
  };

  return (reservePercent) => ({
    ...metrics,
    equipment: {
      value: { purchasesCents: gearTotal, items: gear, surplusSinceFirstCents: since ? since.bottomLineCents : null, firstDate: first, reserveCents: since ? Math.round((since.netRevenueCents * reservePercent) / 100) : null, reservePercent },
      basis: "assumption", unavailable: gear.length ? null : "No equipment purchases recorded.",
      explain: "Purchases are what you recorded. The studio's result since the first purchase comes from all treatments, so it is not what the machine itself earned. The set-aside figure is a what-if: the share of money collected since the first purchase that you could reserve. It doesn't move money.",
    },
    cancellations,
  });
}

export function sinceFirstPeriod(first: string, end: string): Period {
  return { start: first, end: end < first ? addDaysIso(first, 0) : end };
}
