import type { CategorySet } from "./categories";
import type { PracticeExpense } from "./expense";
import { incomeForPeriod, type ExternalIncome } from "./income";
import { monthEnd, monthStart, previousPeriod, sameLastYear, type Comparison, type Period } from "./period";
import { buildProfitAndLoss, changeBp, spendingCents, type PnlColumn, type ProfitAndLossResult } from "./profit-and-loss";
import { practitionerKey } from "./profitability";
import type { RevenueBook } from "./revenue";
import { FEE_TAX_KEY, FEE_TAX_LABEL, HONE_FEE_KEY, HONE_FEE_LABEL, RECORDED_FEE_KEY, RECORDED_FEE_LABEL, STRIPE_FEE_KEY, STRIPE_FEE_LABEL, type StripeFeeBook } from "./stripe-fees";

export type TrendPoint = { readonly taxSeparated: boolean; readonly month: string; readonly revenueCents: number | null; readonly expensesCents: number; readonly bottomLineCents: number | null; readonly lastYearRevenueCents: number | null };

export type Overview =
  | { readonly ok: false; readonly reason: "revenue_unavailable" | "partial_month_unsupported"; readonly months: readonly string[] }
  | {
      readonly ok: true;
      readonly current: PnlColumn;
      readonly compared: Comparison;
      readonly previous: PnlColumn | null;
      readonly lastYear: PnlColumn | null;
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

// Constraint: a month whose card fees Books lacks costs less on paper, so it is no base for a percentage.
const lacksFees = ({ paymentFees: f, processingFeesCents }: PnlColumn) => (f ? f.stripeCents === 0 && f.pendingCount + f.noFeeCount + f.foreignCount > 0 : processingFeesCents === 0);
const feeMonthsMissing = (a: ProfitAndLossResult, b: ProfitAndLossResult) => a.ok && b.ok && !!(a.total.paymentFees ?? b.total.paymentFees) && [...a.columns, ...b.columns].some(lacksFees);

export type OverviewInput = { currency: string; period: Period; comparison?: Comparison; revenue: RevenueBook; expenses: readonly PracticeExpense[]; trendMonths: readonly string[]; categories?: CategorySet; income?: readonly ExternalIncome[]; stripeFees?: StripeFeeBook | null };

// Constraint: a comparison is shown only when both periods have the same bottom-line basis (tax separated or not).
export function buildOverview(input: OverviewInput): Overview {
  const pnl = (p: Period): ProfitAndLossResult => buildProfitAndLoss({ ...input, period: p });
  const cur = pnl(input.period);
  if (!cur.ok) return cur;
  const c = cur.total;
  const against = input.comparison ?? { current: input.period, previous: previousPeriod(input.period), lastYear: sameLastYear(input.period) };
  const measured = pnl(against.current);
  const now = measured.ok ? measured.total : null;
  const comparable = (p: Period | null) => {
    const r = p && now ? pnl(p) : null;
    return r?.ok && r.total.bottomLineKind === now!.bottomLineKind ? r.total : null;
  };
  const prev = comparable(against.previous);
  const ly = comparable(against.lastYear);
  const feesMissing = !!prev && !!against.previous && feeMonthsMissing(measured, pnl(against.previous));
  const change = (then: PnlColumn | null, of: (x: PnlColumn) => number) => (now && then ? changeBp(of(now), of(then)) : null);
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
    const r = pnl({ start: monthStart(m), end: monthEnd(m) });
    const lyMonth = `${Number(m.slice(0, 4)) - 1}${m.slice(4)}`;
    const l = pnl({ start: monthStart(lyMonth), end: monthEnd(lyMonth) });
    return r.ok
      ? { month: m, taxSeparated: r.total.taxCollectedCents !== null, revenueCents: r.total.netRevenueCents, expensesCents: spendingCents(r.total), bottomLineCents: r.total.bottomLineCents, lastYearRevenueCents: l.ok ? l.total.netRevenueCents : null }
      : { month: m, taxSeparated: false, revenueCents: null, expensesCents: 0, bottomLineCents: null, lastYearRevenueCents: l.ok ? l.total.netRevenueCents : null };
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
    compared: { current: against.current, previous: prev ? against.previous : null, lastYear: ly ? against.lastYear : null },
    previous: prev,
    lastYear: ly,
    revenueChangeBp: change(prev, (x) => x.netRevenueCents),
    expensesChangeBp: feesMissing ? null : change(prev, spendingCents),
    bottomLineChangeBp: feesMissing ? null : change(prev, (x) => x.bottomLineCents),
    feesMissing,
    revenueYoyBp: change(ly, (x) => x.netRevenueCents),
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
