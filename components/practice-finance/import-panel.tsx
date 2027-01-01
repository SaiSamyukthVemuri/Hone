"use client";

import { memo, useCallback, useMemo, useRef, useState } from "react";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { cx, CONTROL_MIN_TOUCH, FOCUS_RING } from "@/components/ui/control-base";
import { fieldControlClass } from "@/components/ui/field";
import { StatusPill } from "@/components/ui/status-pill";
import { incomeChoices, pickableCategories, type CategorySet } from "@/lib/practice-finance/categories";
import type { ImportBatch } from "@/lib/practice-finance/data";
import type { PracticeExpense } from "@/lib/practice-finance/expense";
import { money, shortDate } from "@/lib/practice-finance/format";
import type { ExternalIncome } from "@/lib/practice-finance/income";
import type { TaxPolicy } from "@/lib/practice-finance/expense";
import { currencyLabel } from "@/lib/practice-finance/money-text";
import { COLUMN_LABEL, columnsReady, guessCategoryMap, guessColumns, incomeSourceCategories, parseSourceDate, planImport, REQUIRED_COLUMNS, sourceCategories, type CategoryMap, type ColumnKey, type ColumnMap, type PlannedRow } from "@/lib/practice-finance/notion-import";
import { parseCsv } from "@/lib/vendor/freshbos/csv";

import type { PracticeFinanceApi } from "./api";
import { Notice } from "./bits";

const STATUS_TEXT = { ready: "Will import", duplicate: "Already there", covered_by_hone: "In Hone Statements", needs_bank_amount: "Needs bank amount", skipped: "Skipped", error: "Needs fixing" } as const;
const STATUS_TONE = { ready: "success", duplicate: "neutral", covered_by_hone: "info", needs_bank_amount: "warning", skipped: "neutral", error: "danger" } as const;

type ImportReviewRowProps = Pick<PlannedRow, "line" | "date" | "sourceCategory" | "status" | "reason"> & {
  displayCents: number;
  originalCurrency: string | undefined;
  currency: string;
  bankAmount: string;
  onBankAmountChange: (line: number, value: string) => void;
};

const ImportReviewRow = memo(function ImportReviewRow({
  line, date, sourceCategory, status, reason, displayCents, originalCurrency, currency, bankAmount, onBankAmountChange,
}: ImportReviewRowProps) {
  return (
    <tr className="border-t border-line">
      <td className="px-3 py-1.5 tabular-nums text-fg-muted">{line}</td>
      <td className="px-3 py-1.5 tabular-nums">{date ?? "?"}</td>
      <td className="px-3 py-1.5">{sourceCategory || "None"}</td>
      <td className="px-3 py-1.5 text-right tabular-nums">
        {originalCurrency !== undefined ? (
          <>
            <span className="block text-xs text-fg-muted">{displayCents < 0 ? "-" : ""}{currencyLabel(originalCurrency)}{(Math.abs(displayCents) / 100).toFixed(2)}</span>
            <label className="flex items-center justify-end gap-1 text-xs">{currency}
              <input
                aria-label={`Bank amount in ${currency} for row ${line}`}
                inputMode="decimal"
                value={bankAmount}
                onChange={(e) => onBankAmountChange(line, e.target.value)}
                className={cx(fieldControlClass(), "w-24 text-right")}
              />
            </label>
          </>
        ) : money(displayCents, currency)}
      </td>
      <td className="px-3 py-1.5">
        <StatusPill tone={STATUS_TONE[status]}>{STATUS_TEXT[status]}</StatusPill>
        {reason ? <span className="block text-xs text-fg-muted">{reason}</span> : null}
      </td>
    </tr>
  );
});

export function ImportPanel({ api, categories, currency, todayLocal, honeRevenueFrom, expenses, income, batches, onImported, onReversed, taxPolicy }: {
  api: PracticeFinanceApi; categories: CategorySet; currency: string; todayLocal: string; honeRevenueFrom: string | null; taxPolicy?: TaxPolicy;
  expenses: readonly PracticeExpense[]; income: readonly ExternalIncome[]; batches: readonly ImportBatch[];
  onImported: (r: { batch: ImportBatch; expenses: PracticeExpense[]; income: ExternalIncome[] }) => void;
  onReversed: (batchId: string) => void;
}) {
  const [rows, setRows] = useState<Array<Record<string, string>> | null>(null);
  const [fileName, setFileName] = useState("");
  const [columns, setColumns] = useState<ColumnMap>({});
  const [catMap, setCatMap] = useState<CategoryMap>({});
  const [msg, setMsg] = useState<{ tone: "info" | "warning"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [undo, setUndo] = useState<ImportBatch | null>(null);
  const [bank, setBank] = useState<Record<number, string>>({});
  const updateBankAmount = useCallback((line: number, value: string) => {
    setBank((current) => ({ ...current, [line]: value }));
  }, []);
  const request = useRef(crypto.randomUUID());
  const headers = rows?.[0] ? Object.keys(rows[0]) : [];
  const names = useMemo(() => (rows ? sourceCategories(rows, columns) : []), [rows, columns]);
  const generation = useRef(0);
  const [progress, setProgress] = useState<"reading" | "checking" | "failed" | null>(null);
  const [history, setHistory] = useState<Awaited<ReturnType<PracticeFinanceApi["importHistory"]>>>(null);
  async function checkHistory(parsed: Record<string, string>[], cols: ColumnMap) {
    const id = ++generation.current;
    setHistory(null);
    setMsg(null);
    setProgress(cols.date ? "checking" : null);
    if (!cols.date) return;
    const dates = parsed.map(row => parseSourceDate(row[cols.date!] ?? "")).filter((d): d is string => !!d && d <= todayLocal).sort();
    const result = dates.length ? await api.importHistory(dates[0]!, dates[dates.length - 1]!).catch(() => null) : { expenses: [], income: [] };
    if (generation.current !== id) return;
    setProgress(result ? null : "failed");
    setHistory(result);
  }
  const plan = useMemo(() => (rows && history && columnsReady(columns) ? planImport({ rows, columns, categoryMap: catMap, currency, todayLocal, honeRevenueFrom, categories, existingExpenses: [...expenses, ...history.expenses], existingIncome: [...income, ...history.income], bankAmounts: bank, ...(taxPolicy ? { taxPolicy } : {}) }) : null), [rows, history, columns, catMap, currency, todayLocal, honeRevenueFrom, categories, expenses, income, bank, taxPolicy]);
  const m = (c: number) => money(c, currency);

  async function load(file: File) {
    setMsg(null);
    const id = ++generation.current;
    setRows(null);
    setProgress("reading");
    setHistory(null);
    let parsed: Array<Record<string, string>>;
    try { parsed = parseCsv(await file.text()); } catch { if (id !== generation.current) return; setProgress(null); setMsg({ tone: "warning", text: "That file couldn't be read. Export the Notion database as CSV and try again." }); return; }
    if (id !== generation.current) return;
    if (parsed.length === 0) { setProgress(null); setMsg({ tone: "warning", text: "That file has no rows." }); return; }
    const cols = guessColumns(Object.keys(parsed[0]!));
    request.current = crypto.randomUUID();
    void checkHistory(parsed, cols);
    setRows(parsed); setFileName(file.name.slice(0, 100)); setColumns(cols); setBank({});
    setCatMap(guessCategoryMap(sourceCategories(parsed, cols), categories, incomeSourceCategories(parsed, cols)));
  }

  async function run() {
    if (!plan || busy) return;
    const ready = plan.rows.filter((r) => r.status === "ready");
    setBusy(true);
    const r = await api.importBatch({
      clientRequestId: request.current, source: `Notion: ${fileName}`,
      expenses: ready.flatMap((x) => (x.expense ? [{ ...x.expense, receiptReference: x.receiptReference }] : [])),
      income: ready.flatMap((x) => (x.income ? [x.income] : [])),
    });
    setBusy(false);
    if (!r.ok) { setMsg({ tone: "warning", text: r.message }); return; }
    onImported(r);
    setRows(null);
    setMsg({ tone: "info", text: `Imported ${r.expenses.length} expenses and ${r.income.length} income rows. You can undo this import below.` });
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-fg-muted">Bring in your Notion bookkeeping. In Notion, open the database, choose Export, then Markdown &amp; CSV, and upload the CSV here. Receipt files stay in Notion; their names are kept as references. Nothing is saved until you confirm.</p>
      <label className={cx("inline-flex w-fit cursor-pointer items-center rounded-md border border-line-strong px-3 text-sm", CONTROL_MIN_TOUCH, FOCUS_RING)}>
        Choose CSV file
        <input disabled={busy} type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void load(f); }} />
      </label>
      <div role="status" className="empty:hidden text-sm">
        {progress === "reading" ? "Reading CSV…" : progress === "checking" ? "Checking existing transactions…" : null}
        {progress === "failed" && rows ? (
          <div className="flex flex-wrap items-center gap-2">
            <Notice tone="warning">Could not check existing transactions. Import is paused.</Notice>
            <Button disabled={busy} onClick={() => void checkHistory(rows, columns)}>Retry duplicate check</Button>
          </div>
        ) : null}
      </div>
      {msg ? <Notice tone={msg.tone}>{msg.text}</Notice> : null}

      {rows ? (
        <>
          <section className="flex flex-col gap-2 rounded-lg border border-line p-4">
            <h2 className="text-sm font-semibold">1. Match the columns</h2>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {(Object.keys(COLUMN_LABEL) as ColumnKey[]).map((k) => (
                <label key={k} className="flex flex-col gap-1 text-sm">{COLUMN_LABEL[k]}{REQUIRED_COLUMNS.includes(k) ? " (needed)" : ""}
                  <select disabled={busy} value={columns[k] ?? ""} onChange={(e) => { const next = { ...columns, [k]: e.target.value || undefined }; setColumns(next); if (k === "date") void checkHistory(rows, next); if (k === "category" || k === "incomeCategory") setCatMap({ ...guessCategoryMap(sourceCategories(rows, next), categories, incomeSourceCategories(rows, next)), ...catMap }); }} className={fieldControlClass()}>
                    <option value="">Not in the file</option>
                    {headers.map((h) => <option key={h} value={h}>{h}</option>)}
                  </select>
                </label>
              ))}
            </div>
          </section>

          {names.length ? (
            <section className="flex flex-col gap-2 rounded-lg border border-line p-4">
              <h2 className="text-sm font-semibold">2. Match the categories</h2>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {names.map((n) => {
                  const t = catMap[n];
                  const val = !t ? "" : t.kind === "skip" ? "skip" : `${t.kind}:${t.key}`;
                  const choose = !t;
                  return (
                    <label key={n} className="flex flex-col gap-1 text-sm">{n}
                      <select disabled={busy} value={val} onChange={(e) => { const [kind, key] = e.target.value.split(":"); if (!kind) return; setCatMap({ ...catMap, [n]: kind === "skip" ? { kind: "skip" } : { kind: kind as "expense" | "income", key: key! } }); }} aria-invalid={choose || undefined} className={fieldControlClass()}>
                        {choose ? <option value="">Choose where this goes</option> : null}
                        <optgroup label="Expense">{pickableCategories(categories).map((c) => <option key={c.key} value={`expense:${c.key}`}>{c.label}</option>)}</optgroup>
                        <optgroup label="Income">{incomeChoices(categories).map((c) => <option key={c.key} value={`income:${c.key}`}>{c.label}</option>)}</optgroup>
                        <option value="skip">Don&apos;t import</option>
                      </select>
                    </label>
                  );
                })}
              </div>
            </section>
          ) : null}

          {plan ? (
            <section className="flex flex-col gap-3 rounded-lg border border-line p-4">
              <h2 className="text-sm font-semibold">3. Check before importing</h2>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
                {(Object.keys(STATUS_TEXT) as Array<keyof typeof STATUS_TEXT>).map((k) => <div key={k} className="flex justify-between gap-2"><dt>{STATUS_TEXT[k]}</dt><dd className="tabular-nums">{plan.totals[k].count} · {m(plan.totals[k].cents)}</dd></div>)}
              </dl>
              {Object.keys(plan.otherCurrencies).length ? <p className="text-sm text-warning-fg">Not in {currency}: {Object.entries(plan.otherCurrencies).map(([c, v]) => `${v < 0 ? "-" : ""}${currencyLabel(c)}${(Math.abs(v) / 100).toFixed(2)}`).join(", ")}. Add the amount your bank charged to import those rows. No exchange rate is assumed.</p> : null}
              <p className={cx("text-sm", plan.balanced ? "text-success-fg" : "text-danger-fg")}>{plan.balanced ? `All ${plan.rows.length} rows, ${m(plan.sourceCents)} in the file, are accounted for.` : "The totals don't add up. Nothing will be imported."}</p>
              {honeRevenueFrom ? <p className="text-xs text-fg-muted">Treatment income from {shortDate(honeRevenueFrom)} on is already in Hone Statements, so those rows are left out to avoid counting it twice.</p> : null}
              <div className="max-h-[360px] overflow-auto rounded-lg border border-line">
                <table className="w-full min-w-[620px] text-sm">
                  <thead className="sticky top-0 bg-surface-sunken"><tr className="text-left"><th className="px-3 py-2">Row</th><th className="px-3 py-2">Date</th><th className="px-3 py-2">Category</th><th className="px-3 py-2 text-right">Amount</th><th className="px-3 py-2">Result</th></tr></thead>
                  <tbody>
                    {plan.rows.map((r) => (
                      <ImportReviewRow
                        key={r.line}
                        line={r.line}
                        date={r.date}
                        sourceCategory={r.sourceCategory}
                        status={r.status}
                        reason={r.reason}
                        displayCents={r.original?.cents ?? r.cents}
                        originalCurrency={r.original?.currency}
                        currency={currency}
                        bankAmount={bank[r.line] ?? ""}
                        onBankAmountChange={updateBankAmount}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="primary" pending={busy} busyLabel="Importing" disabled={!plan.balanced || plan.totals.ready.count === 0} onClick={() => void run()}>Import {plan.totals.ready.count} rows</Button>
                <Button disabled={busy} onClick={() => setRows(null)}>Cancel</Button>
              </div>
            </section>
          ) : <Notice>Choose the Date column, an amount column and a category column to see the check.</Notice>}
        </>
      ) : null}

      {batches.length ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold">Past imports</h2>
          <ul className="flex flex-col rounded-lg border border-line">
            {batches.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center gap-3 border-t border-line px-4 py-2.5 text-sm first:border-t-0">
                <span className="min-w-0 flex-1"><span className="block truncate font-medium">{b.source}</span><span className="block text-xs text-fg-muted">{shortDate(b.createdAt.slice(0, 10))} · {b.expenseCount} expenses, {b.incomeCount} income</span></span>
                {b.reversedAt ? <StatusPill>Undone</StatusPill> : <Button size="sm" variant="quiet" disabled={busy || progress === "reading"} onClick={() => setUndo(b)}>Undo import</Button>}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <ConfirmDialog open={undo !== null} title="Undo this import?" description="Every expense and income row from this import is removed from your books. They stay in the history, and other entries aren't touched." confirmLabel="Undo import" tone="danger" pending={busy} onCancel={() => setUndo(null)} onConfirm={async () => {
        if (!undo || busy) return;
        setBusy(true);
        const r = await api.reverseBatch(undo.id);
        setBusy(false);
        if (r.ok) {
          onReversed(undo.id);
          // Constraint: the preview and even an in-flight retry can still include the reversed rows.
          if (rows) void checkHistory(rows, columns);
          setMsg({ tone: "info", text: "Import undone." });
        } else setMsg({ tone: "warning", text: r.message });
        setUndo(null);
      }} />
    </div>
  );
}
