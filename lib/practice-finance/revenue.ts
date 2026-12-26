import { localDateString } from "@/lib/booking/tz";
import { COLLECTED_KINDS, treatmentMoney, type Statement, type StatementBucket, type StatementKind, type StatementMoneyLine } from "@/lib/finance/statement";
import type { YearMonth } from "@/lib/finance/statement-period";

import { monthSegments, type Period } from "./period";
import { recordedVisitTax, taxBeforeRefunds, type VisitTaxEvidence } from "./tax";

export type PaymentMethodKey = "card" | "cash" | "e_transfer" | "other";
export type MethodCents = Partial<Record<PaymentMethodKey, number>>;

export type RevenueTotals = {
  readonly grossCollectedCents: number;
  readonly refundsCents: number;
  // Constraint: Statements and Analytics keep these inside collected, so theirs is net collected plus this.
  readonly listedApartCents: number;
  readonly netCollectedCents: number;
  readonly waivedCents: number;
  readonly unresolvedCount: number;
  readonly visits: number;
  readonly treatmentMinutes: number | null;
  readonly taxCollectedCents: number | null;
  readonly byPractitioner: ReadonlyArray<{ readonly id?: string; readonly name: string; readonly netCollectedCents: number }>;
  readonly grossByMethod: MethodCents | null;
};

export type RevenueEntry = {
  readonly appointmentId?: string;
  readonly practitionerId?: string | null;
  readonly feeOnly?: boolean;
  readonly date: string;
  readonly practitioner: string;
  readonly grossCollectedCents: number;
  readonly refundsCents: number;
  readonly listedApartCents?: number;
  readonly netCollectedCents: number;
  readonly waivedCents: number;
  readonly unresolvedCount: number;
  readonly treatmentMinutes: number | null;
  readonly taxCollectedCents: number | null;
  readonly methods?: MethodCents;
  readonly feeGrossCents?: number;
  readonly soleCard?: true;
  readonly otherCurrency?: true;
  readonly taxBeforeRefundsCents?: number;
};

export type RevenueMonthStatus = "exact" | "month_only" | "unavailable";

export type RevenueMonth = {
  readonly month: YearMonth;
  readonly status: RevenueMonthStatus;
  readonly totals: RevenueTotals | null;
};

export type RevenueBook = {
  readonly months: readonly RevenueMonth[];
  readonly entries: readonly RevenueEntry[];
};

export type PeriodRevenue =
  | { readonly ok: true; readonly entriesComplete: boolean; readonly totals: RevenueTotals; readonly entries: readonly RevenueEntry[] }
  | { readonly ok: false; readonly reason: "revenue_unavailable" | "partial_month_unsupported"; readonly months: readonly string[] };

const COLLECTED = new Set<string>(COLLECTED_KINDS);
const FULL_REFUND = new Set<string>(["refunded_card_session", "refunded_card_fee"]);

const METHOD_OF: Partial<Record<StatementKind, PaymentMethodKey>> = {
  collected_card_session: "card", collected_card_fee: "card", refunded_card_session: "card", refunded_card_fee: "card",
  collected_cash: "cash", collected_e_transfer: "e_transfer", collected_other_external: "other",
};
const SESSION_CARD = new Set<string>(["collected_card_session", "refunded_card_session"]);

function addMethods(into: MethodCents, more: MethodCents): MethodCents {
  const out: MethodCents = { ...into };
  for (const [k, v] of Object.entries(more) as Array<[PaymentMethodKey, number]>) out[k] = (out[k] ?? 0) + v;
  return out;
}

export const taxOnPayments = (e: RevenueEntry): number | null => (e.refundsCents === 0 ? e.taxCollectedCents : e.taxBeforeRefundsCents ?? null);

function cents(l: StatementMoneyLine): number {
  return typeof l.cents === "number" && Number.isInteger(l.cents) && l.cents > 0 ? l.cents : 0;
}

// Constraint: fully refunded card payments are already outside collectedCents; subtract partials only.
function bucketTotals(b: StatementBucket) {
  const fullyRefunded = b.kinds.refunded_card_session.cents + b.kinds.refunded_card_fee.cents;
  const partial = b.kinds.refunded_partial.cents;
  return {
    grossCollectedCents: b.collectedCents + fullyRefunded,
    refundsCents: fullyRefunded + partial,
    listedApartCents: partial,
    netCollectedCents: b.collectedCents - partial,
    waivedCents: b.kinds.waived.cents,
    unresolvedCount: b.kinds.unresolved.count + b.kinds.unreadable.count,
    grossByMethod: (Object.entries(METHOD_OF) as Array<[StatementKind, PaymentMethodKey]>).reduce<MethodCents>((m, [kind, method]) => (b.kinds[kind].cents > 0 ? addMethods(m, { [method]: b.kinds[kind].cents }) : m), {}),
  };
}

// Constraint: a paid visit is one the studio kept treatment money for; waived and fully refunded visits are not.
export const isPaidVisit = (e: Pick<RevenueEntry, "feeOnly" | "netCollectedCents">): boolean => !e.feeOnly && e.netCollectedCents > 0;

export function sumEntries(entries: readonly RevenueEntry[]): RevenueTotals {
  const by = new Map<string, { name: string; cents: number }>();
  let gross = 0, refunds = 0, listedApart = 0, net = 0, waived = 0, unresolved = 0, minutes = 0, minutesKnown = true, tax = 0, taxKnown = true;
  let methods: MethodCents | null = {};
  for (const e of entries) {
    gross += e.grossCollectedCents;
    refunds += e.refundsCents;
    listedApart += e.listedApartCents ?? 0;
    net += e.netCollectedCents;
    waived += e.waivedCents;
    unresolved += e.unresolvedCount;
    if (isPaidVisit(e)) {
      if (e.treatmentMinutes === null) minutesKnown = false; else minutes += e.treatmentMinutes;
    }
    if (e.taxCollectedCents === null) taxKnown = false; else tax += e.taxCollectedCents;
    if (e.grossCollectedCents > 0) methods = methods && e.methods ? addMethods(methods, e.methods) : null;
    const key = e.practitionerId ?? `name:${e.practitioner}`;
    const prev = by.get(key);
    by.set(key, { name: e.practitioner, cents: (prev?.cents ?? 0) + e.netCollectedCents });
  }
  return {
    grossCollectedCents: gross, refundsCents: refunds, listedApartCents: listedApart, netCollectedCents: net, waivedCents: waived, unresolvedCount: unresolved,
    visits: entries.filter(isPaidVisit).length,
    treatmentMinutes: minutesKnown ? minutes : null,
    taxCollectedCents: taxKnown ? tax : null,
    byPractitioner: [...by.entries()].map(([key, v]) => ({ ...(key.startsWith("name:") ? {} : { id: key }), name: v.name, netCollectedCents: v.cents })),
    grossByMethod: methods,
  };
}

function addTotals(a: RevenueTotals, b: RevenueTotals): RevenueTotals {
  const by = new Map<string, { id?: string; name: string; cents: number }>();
  for (const p of [...a.byPractitioner, ...b.byPractitioner]) {
    const key = p.id ?? `name:${p.name}`;
    by.set(key, { ...(p.id ? { id: p.id } : {}), name: p.name, cents: (by.get(key)?.cents ?? 0) + p.netCollectedCents });
  }
  return {
    grossCollectedCents: a.grossCollectedCents + b.grossCollectedCents,
    refundsCents: a.refundsCents + b.refundsCents,
    listedApartCents: a.listedApartCents + b.listedApartCents,
    netCollectedCents: a.netCollectedCents + b.netCollectedCents,
    waivedCents: a.waivedCents + b.waivedCents,
    unresolvedCount: a.unresolvedCount + b.unresolvedCount,
    visits: a.visits + b.visits,
    treatmentMinutes: a.treatmentMinutes === null || b.treatmentMinutes === null ? null : a.treatmentMinutes + b.treatmentMinutes,
    taxCollectedCents: a.taxCollectedCents === null || b.taxCollectedCents === null ? null : a.taxCollectedCents + b.taxCollectedCents,
    byPractitioner: [...by.values()].map((v) => ({ ...(v.id ? { id: v.id } : {}), name: v.name, netCollectedCents: v.cents })),
    grossByMethod: a.grossByMethod && b.grossByMethod ? addMethods(a.grossByMethod, b.grossByMethod) : null,
  };
}

export const EMPTY_TOTALS: RevenueTotals = sumEntries([]);

export function revenueMonthFromStatement(input: {
  month: YearMonth;
  statement: Statement;
  timezone: string;
  practitionerNames: Record<string, string>;
  visitMinutes: Record<string, number | null>;
  taxEvidence?: ReadonlyMap<string, VisitTaxEvidence> | null;
}): { month: RevenueMonth; entries: RevenueEntry[] } {
  const entries: RevenueEntry[] = input.statement.visits.map((v) => {
    let collected = 0, fullRefund = 0, partial = 0, waived = 0, unresolved = 0, feeLines = 0, feeCents = 0;
    let methods: MethodCents = {};
    for (const l of v.lines) {
      const method = METHOD_OF[l.kind];
      if (method && cents(l) > 0) methods = addMethods(methods, { [method]: cents(l) });
      if (l.kind === "collected_card_fee" || l.kind === "refunded_card_fee") {
        feeLines += 1;
        feeCents += cents(l);
      }
      if (COLLECTED.has(l.kind)) collected += cents(l);
      else if (FULL_REFUND.has(l.kind)) fullRefund += cents(l);
      else if (l.kind === "refunded_partial") partial += cents(l);
      else if (l.kind === "waived") waived += cents(l);
      else if (l.kind === "unresolved" || l.kind === "unreadable") unresolved += 1;
    }
    const gross = collected + fullRefund;
    const refunds = fullRefund + partial;
    const treatment = treatmentMoney(v.lines);
    const counted = v.lines.filter((l) => l.kind !== "excluded");
    const evidence = input.taxEvidence?.get(v.appointmentId);
    const money = { grossCollectedCents: gross, refundsCents: refunds, feeCollectedCents: feeCents, feeRefundsCents: treatment.feeRefundedCents, unresolvedCount: unresolved };
    const taxBefore = refunds > 0 ? taxBeforeRefunds(evidence, money) : null;
    return {
      appointmentId: v.appointmentId,
      practitionerId: v.practitionerId,
      feeOnly: feeLines > 0 && treatment.keptCents !== null && treatment.keptCents <= 0,
      date: localDateString(new Date(v.startsAt), input.timezone),
      practitioner: v.practitionerId ? input.practitionerNames[v.practitionerId] ?? "Practitioner" : "Unassigned",
      grossCollectedCents: gross,
      refundsCents: refunds,
      netCollectedCents: collected - partial,
      waivedCents: waived,
      unresolvedCount: unresolved,
      treatmentMinutes: input.visitMinutes[v.appointmentId] ?? null,
      taxCollectedCents: input.taxEvidence ? recordedVisitTax(evidence, money) : null,
      ...(partial > 0 ? { listedApartCents: partial } : {}),
      ...(gross > 0 ? { methods } : {}),
      ...(feeCents > 0 ? { feeGrossCents: feeCents } : {}),
      ...(counted.length === 1 && SESSION_CARD.has(counted[0]!.kind) ? { soleCard: true as const } : {}),
      ...(counted.some((l) => l.kind === "other_currency") ? { otherCurrency: true as const } : {}),
      ...(taxBefore !== null ? { taxBeforeRefundsCents: taxBefore } : {}),
    };
  });
  const fromVisits = sumEntries(entries);
  const fromBucket = bucketTotals(input.statement.all);
  const reconciled = input.statement.reconciliation.rowsWithoutAppointment === 0
    && fromVisits.grossCollectedCents === fromBucket.grossCollectedCents
    && fromVisits.refundsCents === fromBucket.refundsCents
    && fromVisits.netCollectedCents === fromBucket.netCollectedCents
    && fromVisits.waivedCents === fromBucket.waivedCents
    && entries.every((e) => e.date.slice(0, 7) === input.month);
  if (reconciled) return { month: { month: input.month, status: "exact", totals: fromVisits }, entries };
  return {
    month: {
      month: input.month,
      status: "month_only",
      totals: {
        ...fromVisits, ...fromBucket, taxCollectedCents: null,
        byPractitioner: input.statement.byPractitioner.map((p) => ({
          name: p.practitionerId ? input.practitionerNames[p.practitionerId] ?? "Practitioner" : "Unassigned",
          netCollectedCents: bucketTotals(p.bucket).netCollectedCents,
        })),
      },
    },
    entries: [],
  };
}

export function unavailableMonth(month: YearMonth): RevenueMonth {
  return { month, status: "unavailable", totals: null };
}

// Constraint: a period never mixes exact dates with whole-month figures; unsupported periods are refused.
export function revenueForPeriod(book: RevenueBook, period: Period): PeriodRevenue {
  const byMonth = new Map(book.months.map((m) => [m.month, m]));
  const missing: string[] = [];
  const partial: string[] = [];
  let totals = EMPTY_TOTALS;
  let entriesComplete = true;
  const entries: RevenueEntry[] = [];
  for (const seg of monthSegments(period)) {
    const m = byMonth.get(seg.month);
    if (!m || m.status === "unavailable" || !m.totals) { missing.push(seg.month); continue; }
    if (m.status === "month_only") {
      if (!seg.wholeMonth) { partial.push(seg.month); continue; }
      entriesComplete = false;
      totals = addTotals(totals, m.totals);
      continue;
    }
    const inSeg = book.entries.filter((e) => e.date >= seg.start && e.date <= seg.end);
    entries.push(...inSeg);
    totals = addTotals(totals, sumEntries(inSeg));
  }
  if (missing.length > 0) return { ok: false, reason: "revenue_unavailable", months: missing };
  if (partial.length > 0) return { ok: false, reason: "partial_month_unsupported", months: partial };
  return { ok: true, totals, entries, entriesComplete };
}
