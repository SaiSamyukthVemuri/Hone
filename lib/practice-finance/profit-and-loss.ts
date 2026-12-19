import { categoryFor, DEFAULT_EXPENSE_CATEGORIES } from "./categories";
import { expenseCostCents, expenseKind, isLive, recoverableTaxCents, type PracticeExpense } from "./expense";
import type { MonthRevenue } from "./revenue";

export type PnlLine = { readonly key: string; readonly label: string; readonly cents: number };

export type PnlColumn = {
  readonly month: string;
  readonly grossCollectedCents: number;
  readonly refundsCents: number;
  readonly taxCollectedCents: number | null;
  readonly netRevenueCents: number;
  readonly operating: readonly PnlLine[];
  readonly operatingTotalCents: number;
  readonly processingFeesCents: number;
  readonly estimatedProfitCents: number;
  readonly marginBp: number | null;
  readonly equipmentCents: number;
  readonly taxPaidOnPurchasesCents: number;
  readonly revenueIncludesTax: boolean;
};

export type ProfitAndLoss = {
  readonly currency: string;
  readonly months: readonly PnlColumn[];
  readonly total: PnlColumn;
};

function monthOf(date: string): string {
  return date.slice(0, 7);
}

// Constraint: recoverable purchase tax, equipment and voided rows never enter operating cost.
function column(month: string, revenue: readonly MonthRevenue[], expenses: readonly PracticeExpense[]): PnlColumn {
  const gross = revenue.reduce((a, r) => a + r.grossCollectedCents, 0);
  const refunds = revenue.reduce((a, r) => a + r.refundsCents, 0);
  const taxKnown = revenue.length > 0 && revenue.every((r) => r.taxCollectedCents !== null);
  const tax = taxKnown ? revenue.reduce((a, r) => a + (r.taxCollectedCents as number), 0) : null;
  const netRevenue = gross - refunds - (tax ?? 0);

  const byCat = new Map<string, number>();
  let equipment = 0;
  let taxPaid = 0;
  for (const e of expenses) {
    if (!isLive(e)) continue;
    taxPaid += recoverableTaxCents(e);
    const cost = expenseCostCents(e);
    if (expenseKind(e) === "equipment") {
      equipment += cost;
      continue;
    }
    byCat.set(e.categoryKey, (byCat.get(e.categoryKey) ?? 0) + cost);
  }
  const order = new Map(DEFAULT_EXPENSE_CATEGORIES.map((c, i) => [c.key, i]));
  const operating = [...byCat.entries()]
    .filter(([k]) => k !== "processing_fees")
    .sort(([a], [b]) => (order.get(a) ?? 999) - (order.get(b) ?? 999))
    .map(([key, cents]) => ({ key, label: categoryFor(key).label, cents }));
  const operatingTotal = operating.reduce((a, l) => a + l.cents, 0);
  const fees = byCat.get("processing_fees") ?? 0;
  const profit = netRevenue - operatingTotal - fees;
  return {
    month,
    grossCollectedCents: gross,
    refundsCents: refunds,
    taxCollectedCents: tax,
    netRevenueCents: netRevenue,
    operating,
    operatingTotalCents: operatingTotal,
    processingFeesCents: fees,
    estimatedProfitCents: profit,
    marginBp: netRevenue > 0 ? Math.round((profit * 10_000) / netRevenue) : null,
    equipmentCents: equipment,
    taxPaidOnPurchasesCents: taxPaid,
    revenueIncludesTax: !taxKnown,
  };
}

export function buildProfitAndLoss(input: {
  currency: string;
  fromMonth: string;
  toMonth: string;
  revenue: readonly MonthRevenue[];
  expenses: readonly PracticeExpense[];
}): ProfitAndLoss {
  const months: string[] = [];
  let [y, m] = input.fromMonth.split("-").map(Number) as [number, number];
  for (let guard = 0; guard < 600; guard += 1) {
    const ym = `${y}-${String(m).padStart(2, "0")}`;
    if (ym > input.toMonth) break;
    months.push(ym);
    m += 1;
    if (m === 13) { m = 1; y += 1; }
  }
  const cur = input.currency.toUpperCase();
  const exp = input.expenses.filter((e) => e.currency.toUpperCase() === cur);
  const inRange = (ym: string) => ym >= input.fromMonth && ym <= input.toMonth;
  const cols = months.map((ym) =>
    column(ym, input.revenue.filter((r) => r.month === ym), exp.filter((e) => monthOf(e.incurredOn) === ym)),
  );
  const total = column(
    "total",
    input.revenue.filter((r) => inRange(r.month)),
    exp.filter((e) => inRange(monthOf(e.incurredOn))),
  );
  return { currency: cur, months: cols, total };
}

export function changeBp(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return Math.round(((current - previous) * 10_000) / Math.abs(previous));
}
