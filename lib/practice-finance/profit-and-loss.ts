import { DEFAULT_EXPENSE_CATEGORIES, type CategorySet } from "./categories";
import { expenseParts, isLive, type PracticeExpense } from "./expense";
import { incomeForPeriod, type ExternalIncome } from "./income";
import { monthSegments, type Period } from "./period";
import { revenueForPeriod, type RevenueBook, type RevenueTotals } from "./revenue";
import { countsPart, feesForPeriod, type PeriodFees, type StripeFeeBook } from "./stripe-fees";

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
  readonly statementNetCents: number;
  readonly externalIncome: readonly PnlLine[];
  readonly externalIncomeCents: number;
  readonly netRevenueCents: number;
  readonly operating: readonly PnlLine[];
  readonly operatingTotalCents: number;
  readonly processingFeesCents: number;
  readonly recordedFeesCents: number;
  readonly paymentFees: PeriodFees | null;
  readonly netAfterFeesCents: number;
  readonly feeLabel?: string;
  readonly treatmentLabel?: string;
  readonly bottomLineCents: number;
  readonly bottomLineKind: BottomLineKind;
  readonly marginBp: number | null;
  readonly equipmentCents: number;
  readonly taxPaidOnPurchasesCents: number;
  readonly depositsCents: number;
  readonly unresolvedPayments: number;
};

export type PnlInput = { currency: string; period: Period; revenue: RevenueBook; expenses: readonly PracticeExpense[]; categories?: CategorySet; income?: readonly ExternalIncome[]; stripeFees?: StripeFeeBook | null };

export type ProfitAndLoss = {
  readonly currency: string;
  readonly period: Period;
  readonly columns: readonly PnlColumn[];
  readonly total: PnlColumn;
  readonly entriesComplete: boolean;
  readonly revenue: RevenueTotals;
};

export type ProfitAndLossResult =
  | ({ readonly ok: true } & ProfitAndLoss)
  | { readonly ok: false; readonly reason: "revenue_unavailable" | "partial_month_unsupported"; readonly months: readonly string[] };

// Constraint: recoverable purchase tax, equipment, deposits and voided rows never enter operating cost.
function column(key: string, period: Period, wholeMonth: boolean, revenue: RevenueTotals, input: PnlInput, cur: string): PnlColumn {
  const set = input.categories ?? DEFAULT_EXPENSE_CATEGORIES;
  const ext = incomeForPeriod(input.income ?? [], period.start, period.end, cur, set);
  const tax = revenue.taxCollectedCents === null ? null : revenue.taxCollectedCents + ext.taxCents;
  const netRevenue = revenue.netCollectedCents + ext.grossCents - (tax ?? 0);
  const byCat = new Map<string, number>();
  let equipment = 0;
  let deposits = 0;
  let taxPaid = 0;
  for (const e of input.expenses) {
    if (!isLive(e) || e.incurredOn < period.start || e.incurredOn > period.end) continue;
    for (const part of expenseParts(e, set)) {
      if (!countsPart(e, part, input.stripeFees)) continue;
      taxPaid += part.recoverableTaxCents;
      if (part.kind === "equipment") equipment += part.costCents;
      else if (part.kind === "deposit") deposits += part.paidCents;
      else byCat.set(part.categoryKey, (byCat.get(part.categoryKey) ?? 0) + part.costCents);
    }
  }
  const order = new Map(set.map((c, i) => [c.key, i]));
  const label = new Map(set.map((c) => [c.key, c.label]));
  const operating = [...byCat.entries()]
    .filter(([k]) => k !== "processing_fees")
    .sort(([a], [b]) => (order.get(a) ?? 999) - (order.get(b) ?? 999))
    .map(([k, cents]) => ({ key: k, label: label.get(k) ?? k, cents }));
  const operatingTotal = operating.reduce((a, l) => a + l.cents, 0);
  const recordedFees = byCat.get("processing_fees") ?? 0;
  const paymentFees = feesForPeriod(input.stripeFees, period, cur, input.expenses, set);
  const fees = recordedFees + (paymentFees ? paymentFees.stripeCents + paymentFees.honeCents + paymentFees.taxCents : 0);
  const bottom = netRevenue - operatingTotal - fees;
  return {
    key, start: period.start, end: period.end, wholeMonth,
    grossCollectedCents: revenue.grossCollectedCents,
    refundsCents: revenue.refundsCents,
    taxCollectedCents: tax,
    statementNetCents: revenue.netCollectedCents,
    externalIncome: ext.byCategory,
    externalIncomeCents: ext.grossCents,
    netRevenueCents: netRevenue,
    operating,
    operatingTotalCents: operatingTotal,
    processingFeesCents: fees,
    recordedFeesCents: recordedFees,
    paymentFees,
    netAfterFeesCents: netRevenue - fees,
    feeLabel: label.get("processing_fees"),
    treatmentLabel: label.get("electrolysis"),
    bottomLineCents: bottom,
    bottomLineKind: tax === null ? "cash_surplus_tax_inclusive" : "estimated_operating_profit",
    marginBp: netRevenue > 0 ? Math.round((bottom * 10_000) / netRevenue) : null,
    equipmentCents: equipment,
    taxPaidOnPurchasesCents: taxPaid,
    depositsCents: deposits,
    unresolvedPayments: revenue.unresolvedCount,
  };
}

export function buildProfitAndLoss(input: PnlInput): ProfitAndLossResult {
  const cur = input.currency.toUpperCase();
  const scoped: PnlInput = { ...input, expenses: input.expenses.filter((e) => e.currency.toUpperCase() === cur) };
  const whole = revenueForPeriod(input.revenue, input.period);
  if (!whole.ok) return whole;
  const columns: PnlColumn[] = [];
  for (const seg of monthSegments(input.period)) {
    const r = revenueForPeriod(input.revenue, { start: seg.start, end: seg.end });
    if (!r.ok) return r;
    columns.push(column(seg.month, seg, seg.wholeMonth, whole.totals.taxCollectedCents === null ? { ...r.totals, taxCollectedCents: null } : r.totals, scoped, cur));
  }
  return { ok: true, currency: cur, period: input.period, columns, total: column("total", input.period, false, whole.totals, scoped, cur), entriesComplete: whole.entriesComplete, revenue: whole.totals };
}

export function changeBp(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return Math.round(((current - previous) * 10_000) / Math.abs(previous));
}

export const BOTTOM_LINE_LABEL: Record<BottomLineKind, string> = {
  estimated_operating_profit: "Estimated operating profit",
  cash_surplus_tax_inclusive: "Cash surplus, including any sales tax collected",
};

export const spendingCents = (c: Pick<PnlColumn, "operatingTotalCents" | "processingFeesCents">): number => c.operatingTotalCents + c.processingFeesCents;
