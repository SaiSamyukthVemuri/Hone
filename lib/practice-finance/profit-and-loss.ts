import { categoryFor, DEFAULT_EXPENSE_CATEGORIES } from "./categories";
import { expenseCostCents, expenseKind, isLive, recoverableTaxCents, type PracticeExpense } from "./expense";
import { monthSegments, type Period } from "./period";
import { revenueForPeriod, type RevenueBook, type RevenueTotals } from "./revenue";

export type PnlLine = { readonly key: string; readonly label: string; readonly cents: number };

export type BottomLineKind = "estimated_operating_profit" | "cash_surplus_tax_inclusive";

export type PnlColumn = {
  readonly key: string;
  readonly start: string;
  readonly end: string;
  readonly wholeMonth: boolean;
  readonly grossCollectedCents: number;
  readonly refundsCents: number;
  readonly taxCollectedCents: number | null;
  readonly netRevenueCents: number;
  readonly operating: readonly PnlLine[];
  readonly operatingTotalCents: number;
  readonly processingFeesCents: number;
  readonly bottomLineCents: number;
  readonly bottomLineKind: BottomLineKind;
  readonly marginBp: number | null;
  readonly equipmentCents: number;
  readonly taxPaidOnPurchasesCents: number;
  readonly unresolvedPayments: number;
};

export type ProfitAndLoss = {
  readonly currency: string;
  readonly period: Period;
  readonly columns: readonly PnlColumn[];
  readonly total: PnlColumn;
  readonly revenue: RevenueTotals;
};

export type ProfitAndLossResult =
  | ({ readonly ok: true } & ProfitAndLoss)
  | { readonly ok: false; readonly reason: "revenue_unavailable" | "partial_month_unsupported"; readonly months: readonly string[] };

// Constraint: recoverable purchase tax, equipment and voided rows never enter operating cost.
function column(key: string, period: Period, wholeMonth: boolean, revenue: RevenueTotals, expenses: readonly PracticeExpense[]): PnlColumn {
  const tax = revenue.taxCollectedCents;
  const netRevenue = revenue.netCollectedCents - (tax ?? 0);
  const byCat = new Map<string, number>();
  let equipment = 0;
  let taxPaid = 0;
  for (const e of expenses) {
    if (!isLive(e) || e.incurredOn < period.start || e.incurredOn > period.end) continue;
    taxPaid += recoverableTaxCents(e);
    const cost = expenseCostCents(e);
    if (expenseKind(e) === "equipment") { equipment += cost; continue; }
    byCat.set(e.categoryKey, (byCat.get(e.categoryKey) ?? 0) + cost);
  }
  const order = new Map(DEFAULT_EXPENSE_CATEGORIES.map((c, i) => [c.key, i]));
  const operating = [...byCat.entries()]
    .filter(([k]) => k !== "processing_fees")
    .sort(([a], [b]) => (order.get(a) ?? 999) - (order.get(b) ?? 999))
    .map(([k, cents]) => ({ key: k, label: categoryFor(k).label, cents }));
  const operatingTotal = operating.reduce((a, l) => a + l.cents, 0);
  const fees = byCat.get("processing_fees") ?? 0;
  const bottom = netRevenue - operatingTotal - fees;
  return {
    key, start: period.start, end: period.end, wholeMonth,
    grossCollectedCents: revenue.grossCollectedCents,
    refundsCents: revenue.refundsCents,
    taxCollectedCents: tax,
    netRevenueCents: netRevenue,
    operating,
    operatingTotalCents: operatingTotal,
    processingFeesCents: fees,
    bottomLineCents: bottom,
    bottomLineKind: tax === null ? "cash_surplus_tax_inclusive" : "estimated_operating_profit",
    marginBp: netRevenue > 0 ? Math.round((bottom * 10_000) / netRevenue) : null,
    equipmentCents: equipment,
    taxPaidOnPurchasesCents: taxPaid,
    unresolvedPayments: revenue.unresolvedCount,
  };
}

export function buildProfitAndLoss(input: { currency: string; period: Period; revenue: RevenueBook; expenses: readonly PracticeExpense[] }): ProfitAndLossResult {
  const cur = input.currency.toUpperCase();
  const expenses = input.expenses.filter((e) => e.currency.toUpperCase() === cur);
  const whole = revenueForPeriod(input.revenue, input.period);
  if (!whole.ok) return whole;
  const columns: PnlColumn[] = [];
  for (const seg of monthSegments(input.period)) {
    const r = revenueForPeriod(input.revenue, { start: seg.start, end: seg.end });
    if (!r.ok) return r;
    columns.push(column(seg.month, seg, seg.wholeMonth, r.totals, expenses));
  }
  return { ok: true, currency: cur, period: input.period, columns, total: column("total", input.period, false, whole.totals, expenses), revenue: whole.totals };
}

export function changeBp(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return Math.round(((current - previous) * 10_000) / Math.abs(previous));
}

export const BOTTOM_LINE_LABEL: Record<BottomLineKind, string> = {
  estimated_operating_profit: "Estimated operating profit",
  cash_surplus_tax_inclusive: "Cash surplus, including any sales tax collected",
};
