import { categoryFor } from "./categories";
import { expenseCostCents, isLive, type PracticeExpense } from "./expense";
import { monthEnd, monthStart, previousPeriod, type Period } from "./period";
import { buildProfitAndLoss, changeBp, type PnlColumn, type ProfitAndLossResult } from "./profit-and-loss";
import type { RevenueBook } from "./revenue";

export type Overview =
  | { readonly ok: false; readonly reason: "revenue_unavailable" | "partial_month_unsupported"; readonly months: readonly string[] }
  | {
      readonly ok: true;
      readonly current: PnlColumn;
      readonly previous: PnlColumn | null;
      readonly revenueChangeBp: number | null;
      readonly expensesChangeBp: number | null;
      readonly bottomLineChangeBp: number | null;
      readonly visits: number;
      readonly averageVisitCents: number | null;
      readonly revenuePerTreatmentHourCents: number | null;
      readonly topCategories: ReadonlyArray<{ label: string; cents: number }>;
      readonly byPractitioner: ReadonlyArray<{ name: string; cents: number }>;
      readonly trend: ReadonlyArray<{ month: string; revenueCents: number | null; expensesCents: number }>;
      readonly unresolvedPayments: number;
    };

const spend = (c: PnlColumn) => c.operatingTotalCents + c.processingFeesCents;

export function buildOverview(input: { currency: string; period: Period; revenue: RevenueBook; expenses: readonly PracticeExpense[]; trendMonths: readonly string[] }): Overview {
  const pnl = (p: Period): ProfitAndLossResult => buildProfitAndLoss({ currency: input.currency, period: p, revenue: input.revenue, expenses: input.expenses });
  const cur = pnl(input.period);
  if (!cur.ok) return cur;
  const prevResult = pnl(previousPeriod(input.period));
  const prev = prevResult.ok && prevResult.total.bottomLineKind === cur.total.bottomLineKind ? prevResult.total : null;
  const c = cur.total;
  const net = c.netRevenueCents;
  const visits = cur.revenue.visits;
  const minutes = cur.revenue.treatmentMinutes;
  const cats = new Map<string, number>();
  for (const e of input.expenses) {
    if (!isLive(e) || e.incurredOn < input.period.start || e.incurredOn > input.period.end || e.currency.toUpperCase() !== input.currency.toUpperCase()) continue;
    const label = categoryFor(e.categoryKey).label;
    cats.set(label, (cats.get(label) ?? 0) + expenseCostCents(e));
  }
  const trend = input.trendMonths.map((m) => {
    const r = pnl({ start: monthStart(m), end: monthEnd(m) });
    return r.ok ? { month: m, revenueCents: r.total.netRevenueCents, expensesCents: spend(r.total) } : { month: m, revenueCents: null, expensesCents: 0 };
  });
  return {
    ok: true,
    current: c,
    previous: prev,
    revenueChangeBp: prev ? changeBp(net, prev.netRevenueCents) : null,
    expensesChangeBp: prev ? changeBp(spend(c), spend(prev)) : null,
    bottomLineChangeBp: prev ? changeBp(c.bottomLineCents, prev.bottomLineCents) : null,
    visits,
    averageVisitCents: visits > 0 ? Math.round(net / visits) : null,
    revenuePerTreatmentHourCents: minutes !== null && minutes > 0 ? Math.round((net * 60) / minutes) : null,
    topCategories: [...cats.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([label, cents]) => ({ label, cents })),
    byPractitioner: [...cur.revenue.byPractitioner].sort((a, b) => b.netCollectedCents - a.netCollectedCents).map((p) => ({ name: p.name, cents: p.netCollectedCents })),
    trend,
    unresolvedPayments: c.unresolvedPayments,
  };
}
