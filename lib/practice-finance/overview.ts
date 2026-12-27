import type { CategorySet } from "./categories";
import type { PracticeExpense } from "./expense";
import { incomeForPeriod, type ExternalIncome } from "./income";
import { addDaysIso, comparisonFor, finishedComparison, monthEnd, monthStart, type Comparison, type Period, type PeriodPreset } from "./period";
import { buildProfitAndLoss, changeBp, spendingCents, type PnlColumn, type ProfitAndLossResult } from "./profit-and-loss";
import { practitionerKey } from "./profitability";
import type { RevenueBook } from "./revenue";
import { FEE_TAX_KEY, FEE_TAX_LABEL, HONE_FEE_KEY, HONE_FEE_LABEL, RECORDED_FEE_KEY, RECORDED_FEE_LABEL, STRIPE_FEE_KEY, STRIPE_FEE_LABEL, type StripeFeeBook } from "./stripe-fees";

export type TrendPoint = { readonly taxSeparated: boolean; readonly month: string; readonly revenueCents: number | null; readonly expensesCents: number; readonly bottomLineCents: number | null; readonly lastYearRevenueCents: number | null; readonly lastYear: Period; readonly later: { readonly after: string; readonly cents: number | null } | null };

export type Overview =
  | { readonly ok: false; readonly reason: "revenue_unavailable" | "partial_month_unsupported"; readonly months: readonly string[] }
  | {
      readonly ok: true;
      readonly current: PnlColumn;
      readonly compared: Comparison | null;
      readonly elapsed: PnlColumn | null;
      readonly previous: PnlColumn | null;
      readonly lastYear: PnlColumn | null;
      readonly knownWholeOnly: readonly string[];
      readonly revenueChangeBp: number | null;
      readonly expensesChangeBp: number | null;
      readonly bottomLineChangeBp: number | null;
      readonly feesMissing: boolean;
      readonly revenueYoyBp: number | null;
      readonly visits: number | null;
      readonly averageVisitCents: number | null;
      readonly revenuePerTreatmentHourCents: number | null;
      readonly spending: ReadonlyArray<{ key: string; label: string; cents: number }>;
      readonly income: ReadonlyArray<{ key: string; label: string; cents: number }>;
      readonly byPractitioner: ReadonlyArray<{ key: string; name: string; cents: number }>;
      readonly trend: readonly TrendPoint[];
      readonly unresolvedPayments: number;
    };

export type OverviewInput = { currency: string; period: Period; asOf?: { preset: PeriodPreset; todayLocal: string }; revenue: RevenueBook; expenses: readonly PracticeExpense[]; trendMonths: readonly string[]; categories?: CategorySet; income?: readonly ExternalIncome[]; stripeFees?: StripeFeeBook | null };

// Constraint: a period with no money has no tax basis of its own, so it can stand beside either one.
const noMoney = (c: PnlColumn) => c.grossCollectedCents === 0 && c.refundsCents === 0 && c.externalIncome.length === 0;

// Constraint: a month with money whose card fees Books lacks costs less on paper, so no percentage.
const lacksFees = (c: PnlColumn) => !noMoney(c) && (c.paymentFees ? c.paymentFees.stripeCents === 0 && c.paymentFees.pendingCount + c.paymentFees.noFeeCount + c.paymentFees.foreignCount > 0 : c.processingFeesCents === 0);
const feeMonthsMissing = (a: ProfitAndLossResult, b: ProfitAndLossResult) => a.ok && b.ok && !!(a.total.paymentFees ?? b.total.paymentFees) && [...a.columns, ...b.columns].some(lacksFees);

// Constraint: a comparison is shown only when both periods have the same bottom-line basis (tax separated or not).
export function buildOverview(input: OverviewInput): Overview {
  const pnl = (p: Period): ProfitAndLossResult => buildProfitAndLoss({ ...input, period: p });
  const cur = pnl(input.period);
  if (!cur.ok) return cur;
  const c = cur.total;
  const same = (r: ProfitAndLossResult) => (r.ok && (r.total.bottomLineKind === c.bottomLineKind || noMoney(r.total)) ? r.total : null);
  const compared = input.asOf ? comparisonFor(input.asOf.preset, input.period, input.asOf.todayLocal) : finishedComparison(input.period);
  const now = compared && pnl(compared.current);
  const before = compared && pnl(compared.previous);
  const yearAgo = compared && pnl(compared.lastYear);
  const elapsed = now && same(now);
  const prev = elapsed && before && same(before);
  const ly = elapsed && yearAgo && same(yearAgo);
  const feesMissing = !!prev && feeMonthsMissing(now, before);
  const knownWholeOnly = [now, yearAgo].flatMap((r) => (r && !r.ok && r.reason === "partial_month_unsupported" ? r.months : []));
  const visits = cur.revenue.visits;
  const minutes = cur.entriesComplete ? cur.revenue.treatmentMinutes : null;
  const statementNetExTax = c.statementNetCents - (cur.revenue.taxCollectedCents ?? 0);
  const taxKnown = cur.revenue.taxCollectedCents !== null;
  const practitionerTax = new Map<string, number>();
  if (taxKnown) {
    for (const entry of input.revenue.entries) {
      if (entry.date < input.period.start || entry.date > input.period.end) continue;
      const key = practitionerKey(entry);
      practitionerTax.set(key, (practitionerTax.get(key) ?? 0) + (entry.taxCollectedCents ?? 0));
    }
  }
  const feesNet = input.revenue.entries.filter((e) => e.feeOnly && e.date >= input.period.start && e.date <= input.period.end)
    .reduce((a, e) => a + e.netCollectedCents - (taxKnown ? e.taxCollectedCents ?? 0 : 0), 0);
  const treatmentNet = statementNetExTax - feesNet;
  const trend = input.trendMonths.map((m): TrendPoint => {
    const month = { start: monthStart(m), end: monthEnd(m) };
    const r = pnl(month);
    const { current, lastYear } = (input.asOf && comparisonFor("this-month", month, input.asOf.todayLocal)) ?? finishedComparison(month);
    const l = pnl(lastYear);
    const rest = r.ok && current.end < month.end ? pnl({ start: addDaysIso(current.end, 1), end: month.end }) : null;
    // Constraint: money dated after today is counted on the month's own tax basis, as its bar is.
    const cents = !r.ok || !rest ? 0 : !rest.ok ? null : r.total.taxCollectedCents === null ? rest.total.statementNetCents + rest.total.externalIncomeCents : rest.total.netRevenueCents;
    const later = cents === 0 ? null : { after: current.end, cents };
    return r.ok
      ? { month: m, taxSeparated: r.total.taxCollectedCents !== null, revenueCents: r.total.netRevenueCents, expensesCents: spendingCents(r.total), bottomLineCents: r.total.bottomLineCents, lastYearRevenueCents: l.ok ? l.total.netRevenueCents : null, lastYear, later }
      : { month: m, taxSeparated: false, revenueCents: null, expensesCents: 0, bottomLineCents: null, lastYearRevenueCents: l.ok ? l.total.netRevenueCents : null, lastYear, later };
  });
  const feeSlices = c.paymentFees
    ? [{ key: STRIPE_FEE_KEY, label: STRIPE_FEE_LABEL, cents: c.paymentFees.stripeCents }, { key: HONE_FEE_KEY, label: HONE_FEE_LABEL, cents: c.paymentFees.honeCents }, { key: FEE_TAX_KEY, label: FEE_TAX_LABEL, cents: c.paymentFees.taxCents }, { key: RECORDED_FEE_KEY, label: RECORDED_FEE_LABEL, cents: c.recordedFeesCents }]
    : [{ key: "processing_fees", label: c.feeLabel ?? "Payment processing fees", cents: c.processingFeesCents }];
  const spending = [...c.operating, ...feeSlices].filter((x) => x.cents !== 0).sort((a, b) => b.cents - a.cents);
  const income = [
    ...(!cur.entriesComplete ? [{ key: "hone_statements", label: "Hone Statements (combined)", cents: statementNetExTax }] : treatmentNet !== 0 || c.externalIncomeCents === 0 ? [{ key: "hone_statements", label: `${c.treatmentLabel ?? "Electrolysis"} (Hone Statements)`, cents: treatmentNet }] : []),
    ...(cur.entriesComplete && feesNet !== 0 ? [{ key: "hone_fees", label: "Cancellation and no-show fees (Hone Statements)", cents: feesNet }] : []),
    ...incomeForPeriod(input.income ?? [], input.period.start, input.period.end, input.currency, input.categories, taxKnown).byCategory.map((x) => ({ key: `external_${x.key}`, label: `${x.label} (recorded outside Hone)`, cents: x.cents })),
  ];
  return {
    ok: true,
    current: c,
    compared,
    elapsed,
    previous: prev,
    lastYear: ly,
    knownWholeOnly,
    revenueChangeBp: elapsed && prev ? changeBp(elapsed.netRevenueCents, prev.netRevenueCents) : null,
    expensesChangeBp: elapsed && prev && !feesMissing ? changeBp(spendingCents(elapsed), spendingCents(prev)) : null,
    bottomLineChangeBp: elapsed && prev && !feesMissing ? changeBp(elapsed.bottomLineCents, prev.bottomLineCents) : null,
    feesMissing,
    revenueYoyBp: elapsed && ly ? changeBp(elapsed.netRevenueCents, ly.netRevenueCents) : null,
    visits: cur.entriesComplete ? visits : null,
    averageVisitCents: cur.entriesComplete && visits > 0 ? Math.round(treatmentNet / visits) : null,
    revenuePerTreatmentHourCents: minutes !== null && minutes > 0 ? Math.round((treatmentNet * 60) / minutes) : null,
    spending,
    income,
    byPractitioner: !cur.entriesComplete ? [] : cur.revenue.byPractitioner.map((p) => {
      const key = p.id ?? `name:${p.name}`;
      return { key, name: p.name, cents: p.netCollectedCents - (practitionerTax.get(key) ?? 0) };
    }).sort((a, b) => b.cents - a.cents),
    trend,
    unresolvedPayments: c.unresolvedPayments,
  };
}
