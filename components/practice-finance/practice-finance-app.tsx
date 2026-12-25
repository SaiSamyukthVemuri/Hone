"use client";

import { useCallback, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { cx, CONTROL_MIN_TOUCH, FOCUS_RING } from "@/components/ui/control-base";
import { budgetView, type BudgetPlan } from "@/lib/practice-finance/budgets";
import type { CategorySet } from "@/lib/practice-finance/categories";
import type { ImportBatch, InboxReceipt, PracticeFinanceData } from "@/lib/practice-finance/data";
import { drill, type DrillQuery, type DrillRow } from "@/lib/practice-finance/drill";
import { checkCurrency } from "@/lib/practice-finance/currency";
import type { PracticeExpense, TaxPolicy } from "@/lib/practice-finance/expense";
import type { ExternalIncome } from "@/lib/practice-finance/income";
import { parseMoneyText } from "@/lib/practice-finance/money-text";
import { buildOverview } from "@/lib/practice-finance/overview";
import { comparisonFor, monthEnd, monthStart, periodFor, sameLastYear, type PeriodPreset } from "@/lib/practice-finance/period";
import { buildProfitability, DEFAULT_ASSUMPTIONS, type Assumptions } from "@/lib/practice-finance/profitability";
import { buildProfitAndLoss } from "@/lib/practice-finance/profit-and-loss";
import { hasUnpostedExpenses, type RecurringExpense } from "@/lib/practice-finance/recurring";
import { revenueForPeriod } from "@/lib/practice-finance/revenue";

import type { OverviewReads, PracticeFinanceApi, UploadReceiptResult } from "./api";
import { Notice, PeriodPicker } from "./bits";
import { BudgetsPanel } from "./budgets-panel";
import { CategoriesPanel } from "./categories-panel";
import { CurrencyReconcile } from "./currency-panel";
import { ExpenseForm } from "./expense-form";
import { ExpensesPanel } from "./expenses-panel";
import { ExportPanel } from "./export-panel";
import { ImportPanel } from "./import-panel";
import { IncomePanel } from "./income-panel";
import { OverviewHome } from "./overview-home";
import { OverviewPanel } from "./overview-panel";
import { PeriodRefused } from "./period-refused";
import { ProfitabilityPanel } from "./profitability-panel";
import { ProfitLossPanel } from "./profit-loss-panel";
import { DrillList, Sheet } from "./sheet";
import { StripeFeesCard } from "./stripe-fees-card";
import { CameraCaptureButton } from "./vendor/camera-capture";

export type PracticeFinanceTab = "overview" | "profitability" | "expenses" | "pnl" | "budgets" | "export";
const TABS: ReadonlyArray<{ key: PracticeFinanceTab; label: string }> = [
  { key: "overview", label: "Overview" },
  { key: "profitability", label: "Profitability" },
  { key: "expenses", label: "Expenses" },
  { key: "pnl", label: "Profit and loss" },
  { key: "budgets", label: "Budgets" },
  { key: "export", label: "Export for accountant" },
];
type Section = "list" | "income" | "categories" | "import";
const SECTIONS: ReadonlyArray<{ key: Section; label: string }> = [
  { key: "list", label: "Expenses" },
  { key: "income", label: "Income outside Hone" },
  { key: "categories", label: "Categories" },
  { key: "import", label: "Import from Notion" },
];

type SheetState =
  | { kind: "none" }
  | { kind: "expense"; editing: PracticeExpense | null; receipt: { id: string; label: string } | null; startWithReceipt: boolean }
  | { kind: "receipt" }
  | { kind: "drill"; incomplete: boolean; title: string; rows: DrillRow[]; total: number };

export function PracticeFinanceApp({ data, api, reads, initialTab = "overview", onReturn }: { data: PracticeFinanceData; api: PracticeFinanceApi; reads: OverviewReads; initialTab?: PracticeFinanceTab; onReturn?: () => void }) {
  const [tab, setTab] = useState<PracticeFinanceTab>(initialTab);
  const showTab = (next: PracticeFinanceTab) => { if (next === "overview" && tab !== "overview") onReturn?.(); setTab(next); };
  const [section, setSection] = useState<Section>("list");
  const [preset, setPreset] = useState<PeriodPreset>("this-month");
  const [custom, setCustom] = useState({ start: `${data.todayLocal.slice(0, 8)}01`, end: data.todayLocal });
  const [expenses, setExpenses] = useState<readonly PracticeExpense[]>(data.expenses);
  const [categories, setCategories] = useState<CategorySet>(data.categories);
  const [income, setIncome] = useState<readonly ExternalIncome[]>(data.income);
  const [budgets, setBudgets] = useState<BudgetPlan>(data.budgets);
  const [inbox, setInbox] = useState<readonly InboxReceipt[]>(data.inbox);
  const [batches, setBatches] = useState<readonly ImportBatch[]>(data.importBatches);
  const [recurring, setRecurring] = useState<readonly RecurringExpense[]>(data.recurring);
  const [stripeFees, setStripeFees] = useState(data.stripeFees ?? null);
  const [assumptions, setAssumptions] = useState<Assumptions>(DEFAULT_ASSUMPTIONS);
  const [sheet, setSheet] = useState<SheetState>({ kind: "none" });
  const [toast, setToast] = useState<string | null>(null);
  const period = useMemo(() => periodFor(preset, data.todayLocal, custom), [preset, data.todayLocal, custom]);
  const { currency, taxLabel } = data.studio;
  const taxPolicy = useMemo<TaxPolicy>(() => ({ country: data.studio.country, registered: data.studio.taxRegistered ?? null, periods: data.studio.taxPeriods }), [data.studio.country, data.studio.taxRegistered, data.studio.taxPeriods]);
  const currencyCheck = useMemo(() => checkCurrency({ currency, expenses, income, recurring, budgets }), [currency, expenses, income, recurring, budgets]);
  const reportsPaused = currencyCheck.status !== "ok";
  const base = useMemo(() => ({ currency, revenue: data.revenue, expenses, categories, income, stripeFees }), [currency, data.revenue, expenses, categories, income, stripeFees]);

  const overview = useMemo(() => buildOverview({ ...base, period, comparison: comparisonFor(period, data.todayLocal, preset), trendMonths: data.months }), [base, period, data.todayLocal, preset, data.months]);
  const pnl = useMemo(() => buildProfitAndLoss({ ...base, period }), [base, period]);
  const lastYear = useMemo(() => {
    const r = buildProfitAndLoss({ ...base, period: sameLastYear(period) });
    return r.ok ? r : null;
  }, [base, period]);
  const profitability = useMemo(() => {
    const rev = revenueForPeriod(data.revenue, period);
    if (!pnl.ok || !rev.ok) return null;
    return buildProfitability({
      period, column: pnl.total, revenue: rev.totals, entries: rev.entries, entriesComplete: rev.entriesComplete, expenses, currency, categories, activity: data.activity, assumptions,
      sinceFirstEquipment: (start) => { const r = buildProfitAndLoss({ ...base, period: { start, end: period.end } }); return r.ok ? r.total : null; },
    });
  }, [data.revenue, data.activity, period, pnl, expenses, currency, categories, assumptions, base]);
  const budgetStatus = useMemo(() => (pnl.ok ? budgetView(budgets, pnl.total, period, categories, currency) : ({ ok: false, reason: "partial_month" } as const)), [pnl, budgets, period, categories, currency]);

  const onDrill = useCallback((q: DrillQuery, title: string, total: number) => {
    const rev = revenueForPeriod(data.revenue, { start: q.start, end: q.end });
    const incomplete = q.kind === "income" && q.source !== "external" && (!rev.ok || !rev.entriesComplete);
    const rows = incomplete ? [] : drill(q, { expenses, entries: rev.ok ? rev.entries : [], income, categories, activity: data.activity, currency, taxSeparated: pnl.ok && pnl.total.taxCollectedCents !== null, stripeFees });
    setSheet({ kind: "drill", incomplete, title, rows, total });
  }, [data.revenue, data.activity, expenses, income, categories, currency, pnl, stripeFees]);

  const upsertExpenses = (saved: PracticeExpense[]) => setExpenses((prev) => {
    const next = prev.slice();
    for (const u of saved) { const i = next.findIndex((e) => e.id === u.id); if (i >= 0) next[i] = u; else next.push(u); }
    return next;
  });
  const firstDay = monthStart(data.months[0] ?? data.todayLocal.slice(0, 7));
  const lastDay = monthEnd(data.todayLocal.slice(0, 7));
  const closeSheet = useCallback(() => setSheet({ kind: "none" }), []);

  return (
    <div className="flex w-full max-w-[1080px] flex-col gap-5">
      <header className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Books</h1>
            <span className="text-xs text-fg-muted">{data.studio.name} · Amounts in {currency} · only you can see this</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => setSheet({ kind: "expense", editing: null, receipt: null, startWithReceipt: false })}>Add expense</Button>
            <Button onClick={() => setSheet({ kind: "receipt" })}>Add receipt</Button>
          </div>
        </div>
        <nav aria-label="Books sections" className="-mx-1 flex gap-1 overflow-x-auto px-1">
          {TABS.map((t) => (
            <button key={t.key} type="button" aria-current={tab === t.key ? "page" : undefined} onClick={() => showTab(t.key)}
              className={cx("shrink-0 rounded-md border px-4 text-sm", CONTROL_MIN_TOUCH, FOCUS_RING, tab === t.key ? "border-accent bg-accent text-on-accent" : "border-line-strong text-fg hover:bg-surface-sunken")}>
              {t.label}{t.key === "expenses" && inbox.length ? ` (${inbox.length} to review)` : ""}
            </button>
          ))}
        </nav>
        {tab !== "budgets" ? <PeriodPicker preset={preset} onPreset={setPreset} custom={custom} onCustom={setCustom} start={period.start} end={period.end} min={firstDay} max={lastDay} /> : null}
      </header>
      {toast ? <div aria-live="polite"><Notice>{toast}</Notice></div> : null}
      {reportsPaused && tab !== "expenses" ? (
        <CurrencyReconcile api={api} check={currencyCheck} onExpense={(e) => upsertExpenses([e])} onIncome={(i) => setIncome((prev) => [...prev.filter((x) => x.id !== i.id), i])}
          onRecurring={(id, amount) => {
            if (hasUnpostedExpenses(recurring.filter((r) => r.id === id), data.todayLocal)) {
              // Constraint: Keep reports paused until the server posts and rechecks the corrected schedule.
              window.location.reload();
              return;
            }
            const v = parseMoneyText(amount, currency); if (v.ok) setRecurring((prev) => prev.map((r) => (r.id === id ? { ...r, template: { ...r.template, currency, totalCents: v.cents, taxCents: 0, taxRecoverable: false } } : r))); }}
          onGoBudgets={() => setTab("budgets")} />
      ) : null}

      {!reportsPaused && tab === "overview" ? (
        <OverviewHome data={data} api={api} reads={reads} period={period} overview={overview}>
          <OverviewPanel overview={overview} currency={currency} taxLabel={taxLabel} multi={data.studio.practitionerCount > 1}
            profitability={profitability} budgets={budgetStatus} onDrill={onDrill} onGoProfitability={() => setTab("profitability")} onGoBudgets={() => setTab("budgets")} onGoFees={() => setTab("pnl")} period={period} />
        </OverviewHome>
      ) : null}
      {!reportsPaused && tab === "profitability" ? (
        profitability ? <ProfitabilityPanel p={profitability} currency={currency} assumptions={assumptions} onAssumptions={setAssumptions} onDrill={onDrill} period={period} />
          : !pnl.ok ? <PeriodRefused reason={pnl.reason} months={pnl.months} /> : null
      ) : null}
      {tab === "expenses" ? (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-1" role="group" aria-label="Expenses sections">
            {SECTIONS.map((s) => <button key={s.key} type="button" aria-pressed={section === s.key} onClick={() => setSection(s.key)} className={cx("rounded-full border px-3 py-1.5 text-sm", FOCUS_RING, section === s.key ? "border-accent bg-accent text-on-accent" : "border-line-strong")}>{s.label}</button>)}
          </div>
          {section === "list" ? (
            <ExpensesPanel api={api} stripeFees={stripeFees} currency={currency} expenses={expenses} recurring={recurring} categories={categories} start={period.start} end={period.end}
              onChange={({ upsert, voided }) => { if (upsert) upsertExpenses(upsert); if (voided) setExpenses((prev) => prev.map((e) => (e.id === voided ? { ...e, voidedAt: new Date().toISOString() } : e))); }}
              onEdit={(e) => setSheet({ kind: "expense", editing: e, receipt: null, startWithReceipt: false })}
              inbox={inbox}
              onUseReceipt={(r) => setSheet({ kind: "expense", editing: null, receipt: { id: r.id, label: `the ${r.contentType === "application/pdf" ? "PDF" : "photo"} saved ${r.uploadedAt.slice(0, 10)}` }, startWithReceipt: false })}
              onDiscarded={(id) => setInbox((x) => x.filter((r) => r.id !== id))} />
          ) : null}
          {section === "income" ? <IncomePanel api={api} categories={categories} onCategories={setCategories} income={income} currency={currency} taxLabel={taxLabel} todayLocal={data.todayLocal} honeRevenueFrom={data.honeRevenueFrom} onChange={({ upsert, voided }) => setIncome((prev) => (upsert ? [...prev.filter((x) => x.id !== upsert.id), upsert] : prev.map((x) => (x.id === voided ? { ...x, voidedAt: new Date().toISOString() } : x))))} /> : null}
          {section === "categories" ? <CategoriesPanel api={api} categories={categories} onSaved={setCategories} /> : null}
          {section === "import" ? (
            <ImportPanel api={api} taxPolicy={taxPolicy} categories={categories} currency={currency} todayLocal={data.todayLocal} honeRevenueFrom={data.honeRevenueFrom} expenses={expenses} income={income} batches={batches}
              onImported={(r) => { upsertExpenses(r.expenses); setIncome((prev) => [...prev, ...r.income]); setBatches((b) => [r.batch, ...b.filter((x) => x.id !== r.batch.id)]); }}
              onReversed={(id) => { const now = new Date().toISOString(); setExpenses((p) => p.map((e) => (e.importBatchId === id && !e.voidedAt ? { ...e, voidedAt: now } : e))); setIncome((p) => p.map((x) => (x.importBatchId === id && !x.voidedAt ? { ...x, voidedAt: now } : x))); setBatches((b) => b.map((x) => (x.id === id ? { ...x, reversedAt: now } : x))); }} />
          ) : null}
        </div>
      ) : null}
      {!reportsPaused && tab === "pnl" ? (
        <>
          <ProfitLossPanel result={pnl} lastYear={lastYear} taxLabel={taxLabel} onDrill={onDrill} />
          {stripeFees ? <StripeFeesCard api={api} book={stripeFees} fees={pnl.ok ? pnl.total.paymentFees : null} currency={currency} categories={categories} expenses={expenses} todayLocal={data.todayLocal} onFees={setStripeFees} onExpenses={upsertExpenses} /> : null}
        </>
      ) : null}
      {tab === "budgets" ? <BudgetsPanel api={api} plan={budgets} categories={categories} currency={currency} onSaved={(p) => setBudgets({ ...p, currency })} /> : null}
      {!reportsPaused && tab === "export" ? <ExportPanel api={api} start={period.start} end={period.end} stripeFees={pnl.ok && pnl.total.paymentFees !== null} includesOutstanding={data.outstandingHref !== null} /> : null}

      <Sheet open={sheet.kind === "expense"} title={sheet.kind === "expense" && sheet.editing ? "Edit expense" : "Add expense"} onClose={closeSheet} wide>
        {sheet.kind === "expense" ? (
          <ExpenseForm
            key={sheet.editing?.id ?? "new"}
            api={api} currency={currency} taxLabel={taxLabel} taxPolicy={taxPolicy} todayLocal={data.todayLocal} existing={expenses}
            editing={sheet.editing} readingEnabled={data.receiptReadingEnabled} categories={categories} onCategories={setCategories}
            startWithReceipt={sheet.startWithReceipt} initialReceipt={sheet.receipt}
            onCancel={closeSheet}
            onOpenExisting={(e) => setSheet({ kind: "expense", editing: e, receipt: null, startWithReceipt: false })}
            onSaved={(saved) => {
              upsertExpenses(saved);
              const used = new Set(saved.map((e) => e.receiptId));
              setInbox((x) => x.filter((r) => !used.has(r.id)));
              setToast(saved.length > 1 ? `Saved ${saved.length} expenses.` : "Expense saved.");
              closeSheet();
            }}
          />
        ) : null}
      </Sheet>
      <Sheet open={sheet.kind === "receipt"} title="Add receipt" onClose={closeSheet}>
        {sheet.kind === "receipt" ? (
          <ReceiptStart api={api}
            onDetails={(r) => setSheet({ kind: "expense", editing: null, receipt: { id: r.receiptId, label: "the receipt you just added" }, startWithReceipt: true })}
            onLater={(r, file) => { setInbox((x) => [{ id: r.receiptId, uploadedAt: new Date().toISOString(), contentType: file.type || "image/jpeg", byteSize: file.size }, ...x]); setToast("Receipt saved to your inbox under Expenses."); closeSheet(); }} />
        ) : null}
      </Sheet>
      <Sheet open={sheet.kind === "drill"} title={sheet.kind === "drill" ? sheet.title : ""} onClose={closeSheet} wide>
        {sheet.kind === "drill" && sheet.incomplete ? <p>Individual payment details are unavailable for part of this period.</p> : sheet.kind === "drill" ? <DrillList rows={sheet.rows} currency={currency} total={sheet.total} onOpen={(r) => r.expense && setSheet({ kind: "expense", editing: r.expense, receipt: null, startWithReceipt: false })} /> : null}
      </Sheet>
    </div>
  );
}

function ReceiptStart({ api, onDetails, onLater }: { api: PracticeFinanceApi; onDetails: (r: Extract<UploadReceiptResult, { ok: true }>) => void; onLater: (r: Extract<UploadReceiptResult, { ok: true }>, file: File) => void }) {
  const [state, setState] = useState<{ status: "idle" } | { status: "saving" } | { status: "saved"; r: Extract<UploadReceiptResult, { ok: true }>; file: File } | { status: "error"; message: string }>({ status: "idle" });
  const input = useRef<HTMLInputElement>(null);
  const uploading = useRef(false);
  async function take(file: File) {
    if (uploading.current || state.status === "saved") return;
    uploading.current = true;
    setState({ status: "saving" });
    try {
      const r = await api.uploadReceipt(file);
      setState(r.ok ? { status: "saved", r, file } : { status: "error", message: r.message });
    } catch {
      setState({ status: "error", message: "Could not confirm the upload. Check the receipt inbox before retrying." });
    } finally {
      uploading.current = false;
    }
  }
  if (state.status === "saved") {
    return (
      <div className="flex flex-col gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element -- local object URL preview of the owner's own upload */}
        {state.r.previewUrl ? <img src={state.r.previewUrl} alt="The receipt you added" className="max-h-64 w-fit rounded-md border border-line object-contain" /> : <p className="text-sm">PDF saved.</p>}
        <p className="text-sm text-fg-muted">The receipt is saved privately. Add its details now, or keep it in your inbox for later.</p>
        <div className="flex flex-wrap gap-2"><Button variant="primary" onClick={() => onDetails(state.r)}>Add details now</Button><Button onClick={() => onLater(state.r, state.file)}>Save for later</Button></div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) void take(f); }}>
      <div className="flex flex-col items-center gap-3 rounded-xl border-2 border-dashed border-line-strong px-4 py-8 text-center">
        <p className="text-sm">Take a photo, choose a file, or drop a photo or PDF here.</p>
        <div className="flex flex-wrap justify-center gap-2">
          <CameraCaptureButton onFile={(f) => void take(f)} />
          <Button onClick={() => input.current?.click()}>Choose photo or PDF</Button>
        </div>
        <input ref={input} type="file" accept="image/*,application/pdf" className="hidden" aria-label="Receipt file" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void take(f); }} />
      </div>
      {state.status === "saving" ? <p className="text-sm text-fg-muted" aria-live="polite">Saving the receipt</p> : null}
      {state.status === "error" ? <Notice tone="warning">{state.message}</Notice> : null}
      <p className="text-xs text-fg-muted">Receipts are stored privately for your studio. Automatic reading is off; you check every detail yourself.</p>
    </div>
  );
}
