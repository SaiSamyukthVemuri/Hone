import { expenseCostCents, isLive, type PracticeExpense } from "./expense";
import { categoryFor } from "./categories";
import { buildProfitAndLoss, changeBp, type PnlColumn } from "./profit-and-loss";
import type { MonthRevenue } from "./revenue";
import { monthOfDate, previousPeriod, type Period } from "./period";

export type Overview = {
  readonly current: PnlColumn;
  readonly previous: PnlColumn;
  readonly revenueChangeBp: number | null;
  readonly expensesChangeBp: number | null;
  readonly profitChangeBp: number | null;
  readonly visits: number;
  readonly averageVisitCents: number | null;
  readonly revenuePerTreatmentHourCents: number | null;
  readonly topCategories: ReadonlyArray<{ label: string; cents: number }>;
  readonly byPractitioner: ReadonlyArray<{ name: string; cents: number }>;
  readonly trend: ReadonlyArray<{ month: string; revenueCents: number; expensesCents: number }>;
  readonly unresolvedPayments: number;
};

export function buildOverview(input: { currency: string; period: Period; revenue: readonly MonthRevenue[]; expenses: readonly PracticeExpense[]; trendMonths: readonly string[] }): Overview {
  const pnl = (p: Period) => buildProfitAndLoss({ currency: input.currency, fromMonth: monthOfDate(p.start), toMonth: monthOfDate(p.end), revenue: input.revenue, expenses: input.expenses.filter((e) => e.incurredOn >= p.start && e.incurredOn <= p.end) });
  const cur = pnl(input.period);
  const prev = pnl(previousPeriod(input.period));
  const inMonths = (r: MonthRevenue) => r.month >= monthOfDate(input.period.start) && r.month <= monthOfDate(input.period.end);
  const rev = input.revenue.filter(inMonths);
  const visits = rev.reduce((a, r) => a + r.visits, 0);
  const minutesKnown = rev.length > 0 && rev.every((r) => r.treatmentMinutes !== null);
  const minutes = rev.reduce((a, r) => a + (r.treatmentMinutes ?? 0), 0);
  const net = cur.total.netRevenueCents;
  const cats = new Map<string, number>();
  for (const e of input.expenses) {
    if (!isLive(e) || e.incurredOn < input.period.start || e.incurredOn > input.period.end) continue;
    const label = categoryFor(e.categoryKey).label;
    cats.set(label, (cats.get(label) ?? 0) + expenseCostCents(e));
  }
  const prac = new Map<string, number>();
  for (const r of rev) for (const p of r.byPractitioner) prac.set(p.name, (prac.get(p.name) ?? 0) + p.netCollectedCents);
  const allPnl = buildProfitAndLoss({ currency: input.currency, fromMonth: input.trendMonths[0] ?? "2000-01", toMonth: input.trendMonths[input.trendMonths.length - 1] ?? "2000-01", revenue: input.revenue, expenses: input.expenses });
  const spend = (c: PnlColumn) => c.operatingTotalCents + c.processingFeesCents;
  return {
    current: cur.total,
    previous: prev.total,
    revenueChangeBp: changeBp(net, prev.total.netRevenueCents),
    expensesChangeBp: changeBp(spend(cur.total), spend(prev.total)),
    profitChangeBp: changeBp(cur.total.estimatedProfitCents, prev.total.estimatedProfitCents),
    visits,
    averageVisitCents: visits > 0 ? Math.round(net / visits) : null,
    revenuePerTreatmentHourCents: minutesKnown && minutes > 0 ? Math.round((net * 60) / minutes) : null,
    topCategories: [...cats.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([label, cents]) => ({ label, cents })),
    byPractitioner: [...prac.entries()].sort((a, b) => b[1] - a[1]).map(([name, cents]) => ({ name, cents })),
    trend: allPnl.months.map((m) => ({ month: m.month, revenueCents: m.netRevenueCents, expensesCents: spend(m) })),
    unresolvedPayments: rev.reduce((a, r) => a + r.unresolvedCount, 0),
  };
}
