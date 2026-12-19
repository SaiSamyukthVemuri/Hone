"use client";

import { useMemo, useState } from "react";

import { cx, CONTROL_MIN_TOUCH, FOCUS_RING } from "@/components/ui/control-base";
import type { PracticeFinanceData } from "@/lib/practice-finance/data";
import type { PracticeExpense } from "@/lib/practice-finance/expense";
import { buildOverview } from "@/lib/practice-finance/overview";
import { monthOfDate, periodFor, sameLastYear, type PeriodPreset } from "@/lib/practice-finance/period";
import { buildProfitAndLoss } from "@/lib/practice-finance/profit-and-loss";

import type { PracticeFinanceApi } from "./api";
import { PeriodPicker } from "./bits";
import { ExpensesPanel } from "./expenses-panel";
import { ExportPanel } from "./export-panel";
import { OverviewPanel } from "./overview-panel";
import { ProfitLossPanel } from "./profit-loss-panel";

export type PracticeFinanceTab = "overview" | "expenses" | "pnl" | "export";
const TABS: ReadonlyArray<{ key: PracticeFinanceTab; label: string }> = [
  { key: "overview", label: "Overview" },
  { key: "expenses", label: "Expenses" },
  { key: "pnl", label: "Profit and loss" },
  { key: "export", label: "Export for accountant" },
];

export function PracticeFinanceApp({ data, api, initialTab = "overview" }: { data: PracticeFinanceData; api: PracticeFinanceApi; initialTab?: PracticeFinanceTab }) {
  const [tab, setTab] = useState<PracticeFinanceTab>(initialTab);
  const [preset, setPreset] = useState<PeriodPreset>("this-month");
  const [custom, setCustom] = useState({ start: `${data.todayLocal.slice(0, 8)}01`, end: data.todayLocal });
  const [expenses, setExpenses] = useState<readonly PracticeExpense[]>(data.expenses);
  const period = useMemo(() => periodFor(preset, data.todayLocal, custom), [preset, data.todayLocal, custom]);
  const { currency, taxLabel } = data.studio;

  const overview = useMemo(() => buildOverview({ currency, period, revenue: data.revenue, expenses, trendMonths: data.months }), [currency, period, data.revenue, expenses, data.months]);
  const pnl = useMemo(() => buildProfitAndLoss({ currency, fromMonth: monthOfDate(period.start), toMonth: monthOfDate(period.end), revenue: data.revenue, expenses: expenses.filter((e) => e.incurredOn >= period.start && e.incurredOn <= period.end) }), [currency, period, data.revenue, expenses]);
  const lastYear = useMemo(() => {
    const ly = sameLastYear(period);
    if (!data.months.includes(monthOfDate(ly.start))) return null;
    return buildProfitAndLoss({ currency, fromMonth: monthOfDate(ly.start), toMonth: monthOfDate(ly.end), revenue: data.revenue, expenses: expenses.filter((e) => e.incurredOn >= ly.start && e.incurredOn <= ly.end) });
  }, [currency, period, data.revenue, data.months, expenses]);

  return (
    <div className="flex w-full max-w-[1040px] flex-col gap-6">
      <header className="flex flex-col gap-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">Books</h1>
          <span className="text-xs text-fg-muted">{data.studio.name} · {currency} · only you can see this</span>
        </div>
        <nav aria-label="Books sections" className="-mx-1 flex gap-1 overflow-x-auto px-1">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              aria-current={tab === t.key ? "page" : undefined}
              onClick={() => setTab(t.key)}
              className={cx("shrink-0 rounded-md border px-4 text-sm", CONTROL_MIN_TOUCH, FOCUS_RING, tab === t.key ? "border-accent bg-accent text-on-accent" : "border-line-strong text-fg hover:bg-surface-sunken")}
            >
              {t.label}
            </button>
          ))}
        </nav>
        <PeriodPicker preset={preset} onPreset={setPreset} custom={custom} onCustom={setCustom} start={period.start} end={period.end} />
      </header>

      {tab === "overview" ? (
        <OverviewPanel overview={overview} currency={currency} taxLabel={taxLabel} multi={data.studio.practitionerCount > 1} outstandingHref={data.outstandingHref} />
      ) : null}
      {tab === "expenses" ? (
        <ExpensesPanel
          api={api} currency={currency} taxLabel={taxLabel} todayLocal={data.todayLocal} expenses={expenses} recurring={data.recurring}
          readingEnabled={data.receiptReadingEnabled} start={period.start} end={period.end}
          onChange={({ upsert, voided }) => setExpenses((prev) => {
            let next = prev.slice();
            if (upsert) for (const u of upsert) { const i = next.findIndex((e) => e.id === u.id); if (i >= 0) next[i] = u; else next.push(u); }
            if (voided) next = next.map((e) => (e.id === voided ? { ...e, voidedAt: new Date().toISOString() } : e));
            return next;
          })}
        />
      ) : null}
      {tab === "pnl" ? <ProfitLossPanel pnl={pnl} lastYear={lastYear} taxLabel={taxLabel} /> : null}
      {tab === "export" ? <ExportPanel api={api} start={period.start} end={period.end} /> : null}
    </div>
  );
}
