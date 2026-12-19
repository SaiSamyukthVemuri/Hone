import { categoryFor, type CategorySet } from "./categories";
import { expenseParts, isLive, type PracticeExpense } from "./expense";
import { addDaysIso, monthSegments, isWholeMonths, type Period } from "./period";
import type { PnlColumn } from "./profit-and-loss";
import type { RevenueEntry, RevenueTotals } from "./revenue";

export type EntryMode = "thermo" | "blend" | "galv";

export type AppointmentFact = {
  readonly id: string;
  readonly localDate: string;
  readonly status: "completed" | "cancelled" | "no_show" | "confirmed";
  readonly practitioner: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly createdAt: string;
  readonly cancelledAt: string | null;
  readonly treatments: ReadonlyArray<{ readonly mode: EntryMode; readonly modality: string | null }>;
  readonly feeCollectedCents: number;
};

export type ActivityBook = { readonly status: "available"; readonly appointments: readonly AppointmentFact[] } | { readonly status: "unavailable"; readonly reason: string };

export type Basis = "actual" | "estimate" | "assumption";
export type Metric<T> = { readonly value: T | null; readonly basis: Basis; readonly unavailable: string | null; readonly explain: string };

export type ModalityKey = "thermolysis" | "blend" | "galvanic" | "mixed" | "not_recorded";
export const MODALITY_LABEL: Record<ModalityKey, string> = {
  thermolysis: "Thermolysis",
  blend: "Blend",
  galvanic: "Galvanic",
  mixed: "More than one modality",
  not_recorded: "Modality not recorded",
};
export type RankRow = { readonly key: string; readonly label: string; readonly cents: number; readonly visits: number; readonly minutes: number; readonly multiplexCents?: number };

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
  readonly equipment: Metric<{ purchasesCents: number; items: ReadonlyArray<{ date: string; label: string; cents: number }>; surplusSinceFirstCents: number | null; firstDate: string | null; reserveCents: number; reservePercent: number }>;
  readonly cancellations: Metric<{ noShows: number; lateCancels: number; earlyCancels: number; refilled: number; unfilled: number; feesCollectedCents: number; lostEstimateCents: number }>;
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

export function cancellationFacts(appointments: readonly AppointmentFact[], period: Period, lateCancelHours: number) {
  let noShows = 0, lateCancels = 0, earlyCancels = 0, refilled = 0, fees = 0;
  const unfilledSlots: AppointmentFact[] = [];
  const done = appointments.filter((a) => a.status === "completed");
  for (const a of appointments) {
    if (a.localDate < period.start || a.localDate > period.end) continue;
    if (a.status !== "no_show" && a.status !== "cancelled") continue;
    fees += a.feeCollectedCents;
    const late = a.status === "no_show" || (a.cancelledAt !== null && hours(a.cancelledAt, a.startsAt) < lateCancelHours);
    if (!late) { earlyCancels++; continue; }
    if (a.status === "no_show") noShows++; else lateCancels++;
    const since = a.cancelledAt ?? a.createdAt;
    const filled = done.some((b) => b.id !== a.id && b.practitioner === a.practitioner && Date.parse(b.startsAt) < Date.parse(a.endsAt) && Date.parse(b.endsAt) > Date.parse(a.startsAt) && b.createdAt >= since);
    if (filled) refilled++; else unfilledSlots.push(a);
  }
  return { noShows, lateCancels, earlyCancels, refilled, unfilledSlots, feesCollectedCents: fees };
}

export function buildProfitability(input: {
  period: Period;
  column: PnlColumn;
  revenue: RevenueTotals;
  entries: readonly RevenueEntry[];
  expenses: readonly PracticeExpense[];
  currency: string;
  categories: CategorySet;
  activity: ActivityBook;
  sinceFirstEquipment: (start: string) => PnlColumn | null;
  assumptions?: Assumptions;
}): Profitability {
  const { column: c, revenue, period, categories: set } = input;
  const as = input.assumptions ?? DEFAULT_ASSUMPTIONS;
  const taxSeparated = revenue.taxCollectedCents !== null;
  const treatmentNet = revenue.netCollectedCents - (revenue.taxCollectedCents ?? 0);
  const minutes = revenue.treatmentMinutes;
  const visits = revenue.visits;
  const taxNote = taxSeparated ? "" : " Sales tax is not separated on every payment yet, so these amounts include any tax collected.";
  const noMinutes = minutes === null ? "Treatment time isn't recorded on every paid visit in this period." : minutes === 0 ? "No treatment time recorded in this period." : null;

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
  const modal = new Map<ModalityKey, { cents: number; visits: number; minutes: number; multiplexCents: number }>();
  const people = new Map<string, { cents: number; visits: number; minutes: number }>();
  for (const e of input.entries) {
    const amount = e.netCollectedCents - (taxSeparated ? e.taxCollectedCents ?? 0 : 0);
    const counts = e.grossCollectedCents > 0 || e.waivedCents > 0 ? 1 : 0;
    const m = modalityOf(facts && e.appointmentId ? facts.get(e.appointmentId) : undefined);
    const row = modal.get(m.key) ?? { cents: 0, visits: 0, minutes: 0, multiplexCents: 0 };
    row.cents += amount; row.visits += counts; row.minutes += e.treatmentMinutes ?? 0;
    if (m.multiplex) row.multiplexCents += amount;
    modal.set(m.key, row);
    const p = people.get(e.practitioner) ?? { cents: 0, visits: 0, minutes: 0 };
    p.cents += amount; p.visits += counts; p.minutes += e.treatmentMinutes ?? 0;
    people.set(e.practitioner, p);
  }
  const variable = consumables + c.processingFeesCents;
  const fixed = c.operatingTotalCents - consumables;
  const contribution = visits > 0 ? Math.floor((treatmentNet - variable) / visits) : 0;
  const months = isWholeMonths(period) ? monthSegments(period).length : null;

  const first = gear[0]?.date ?? null;
  const since = first ? input.sinceFirstEquipment(first) : null;
  const collectedSince = since ? since.netRevenueCents : 0;
  const gearTotal = gear.reduce((a, g) => a + g.cents, 0);

  const canc = input.activity.status === "available" ? cancellationFacts(input.activity.appointments, period, as.lateCancelHours) : null;
  const perMinute = minutes && minutes > 0 ? treatmentNet / minutes : null;
  const variablePerVisit = visits > 0 ? variable / visits : 0;
  const lost = canc && perMinute !== null
    ? Math.max(0, Math.round(canc.unfilledSlots.reduce((a, s) => a + Math.max(0, hours(s.startsAt, s.endsAt) * 60) * perMinute, 0) - canc.unfilledSlots.length * variablePerVisit - canc.feesCollectedCents))
    : null;

  return {
    taxSeparated,
    revenuePerTreatmentHour: {
      value: noMinutes ? null : perHour(treatmentNet, minutes!), basis: "actual", unavailable: noMinutes,
      explain: `Hone Statement payments for visits in this period, after refunds, divided by the treatment time recorded on those visits.${taxNote}`,
    },
    profitPerBillableHour: {
      value: noMinutes ? null : perHour(c.bottomLineCents, minutes!), basis: "actual", unavailable: noMinutes,
      explain: `${taxSeparated ? "Estimated operating profit" : "Cash surplus"} for the period (money in, less operating costs and processing fees) divided by recorded treatment hours. Equipment purchases and refundable deposits are left out.${c.externalIncomeCents ? " It includes income you recorded outside Hone." : ""}${taxNote}`,
    },
    consumablesPerAppointment: {
      value: visits > 0 ? Math.round(consumables / visits) : null, basis: "estimate", unavailable: visits > 0 ? null : "No paid visits in this period.",
      explain: "What you bought in consumable categories in this period, divided by paid visits. It shows purchases, not what was actually used, so a bulk order makes one month look high. Choose which categories count as consumables in Categories.",
    },
    byModality: {
      value: facts ? [...modal.entries()].map(([k, r]) => ({ key: k, label: MODALITY_LABEL[k], cents: r.cents, visits: r.visits, minutes: r.minutes, ...(k === "thermolysis" && r.multiplexCents ? { multiplexCents: r.multiplexCents } : {}) })).sort((a, b) => b.cents - a.cents) : null,
      basis: "actual", unavailable: facts ? null : input.activity.status === "unavailable" ? input.activity.reason : null,
      explain: "Each paid visit is counted once, under the modality recorded in its treatment entries. MultiPlex is part of Thermolysis. A visit with entries in more than one mode is shown as more than one modality, not split or counted twice.",
    },
    byPractitioner: {
      value: [...people.entries()].map(([name, r]) => ({ key: name, label: name, ...r })).sort((a, b) => b.cents - a.cents), basis: "actual", unavailable: null,
      explain: "Hone Statement payments after refunds, by the practitioner on the visit.",
    },
    breakEven: {
      value: visits > 0 && contribution > 0 ? { visitsNeeded: Math.ceil(fixed / contribution), visitsActual: visits, fixedCents: fixed, contributionPerVisitCents: contribution, months } : null,
      basis: "estimate", unavailable: visits === 0 ? "No paid visits in this period." : contribution <= 0 ? "Each visit doesn't cover its supplies and fees yet, so there is no break-even point." : null,
      explain: "Fixed costs are your operating expenses except consumables. Each visit leaves its average payment less average consumables and processing fees. Break-even is fixed costs divided by that amount, rounded up. Unpaid owner time, missing receipts or unseparated tax change it.",
    },
    equipment: {
      value: { purchasesCents: gearTotal, items: gear, surplusSinceFirstCents: since ? since.bottomLineCents : null, firstDate: first, reserveCents: Math.round((collectedSince * as.reservePercent) / 100), reservePercent: as.reservePercent },
      basis: "assumption", unavailable: gear.length ? null : "No equipment purchases recorded.",
      explain: "Purchases are what you recorded. The studio's result since the first purchase comes from all treatments, so it is not what the machine itself earned. The set-aside figure is a what-if: the share of money collected since the first purchase that you could reserve. It doesn't move money.",
    },
    cancellations: {
      value: canc && lost !== null ? { noShows: canc.noShows, lateCancels: canc.lateCancels, earlyCancels: canc.earlyCancels, refilled: canc.refilled, unfilled: canc.unfilledSlots.length, feesCollectedCents: canc.feesCollectedCents, lostEstimateCents: lost } : null,
      basis: "estimate", unavailable: !canc ? (input.activity.status === "unavailable" ? input.activity.reason : "Appointments aren't available.") : lost === null ? noMinutes : null,
      explain: `Counts come from your appointments. A cancellation counts when it came less than ${as.lateCancelHours} hours before the start. A slot is refilled when another completed visit with the same practitioner, booked after the cancellation, overlaps it. The estimate values each unfilled slot at your average earnings per treatment minute, less average supplies and fees, less cancellation and no-show fees collected.`,
    },
  };
}

export function sinceFirstPeriod(first: string, end: string): Period {
  return { start: first, end: end < first ? addDaysIso(first, 0) : end };
}
