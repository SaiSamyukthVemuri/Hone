import { shiftYearMonth, type YearMonth } from "@/lib/finance/statement-period";

import type { PracticeFinanceData } from "./data";
import type { ActivityBook } from "./profitability";
import { unavailableMonth, type RevenueBook } from "./revenue";

export type OlderBooks = { readonly revenue: RevenueBook; readonly activity: ActivityBook };

export const ACTIVITY_LOADING: ActivityBook = { status: "unavailable", reason: "Appointments are still loading." };

export const olderUnavailable = (months: readonly YearMonth[]): OlderBooks => ({
  revenue: { months: months.map(unavailableMonth), entries: [] },
  activity: { status: "unavailable", reason: "Appointments couldn't be read just now." },
});

export function firstMonths(thisMonth: YearMonth): YearMonth[] {
  return [shiftYearMonth(thisMonth, -12), shiftYearMonth(thisMonth, -1), thisMonth];
}

// Constraint: a month comes from one read only, so a payment can never be counted twice.
export function withOlder(data: PracticeFinanceData, older: OlderBooks): PracticeFinanceData {
  const have = new Set(data.revenue.months.map((m) => m.month));
  const byDate = <T,>(rows: readonly T[], monthOf: (row: T) => string) => rows.slice().sort((a, b) => monthOf(a).localeCompare(monthOf(b)));
  return {
    ...data,
    revenue: {
      months: byDate([...older.revenue.months.filter((m) => !have.has(m.month)), ...data.revenue.months], (m) => m.month),
      entries: byDate([...older.revenue.entries.filter((e) => !have.has(e.date.slice(0, 7))), ...data.revenue.entries], (e) => e.date.slice(0, 7)),
    },
    activity: older.activity,
    loadingMonths: [],
  };
}
