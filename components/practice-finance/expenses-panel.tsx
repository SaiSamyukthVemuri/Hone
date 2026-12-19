"use client";

import { useMemo, useState } from "react";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { cx, CONTROL_MIN_TOUCH, FOCUS_RING } from "@/components/ui/control-base";
import { categoryFor, DEFAULT_EXPENSE_CATEGORIES } from "@/lib/practice-finance/categories";
import { expenseCostCents, isLive, type ExpenseFormInput, type PracticeExpense } from "@/lib/practice-finance/expense";
import { expenseLedgerCsv } from "@/lib/practice-finance/accountant-export";
import { money, shortDate } from "@/lib/practice-finance/format";
import type { RecurringExpense } from "@/lib/practice-finance/recurring";
import { RECURRING_FREQUENCIES } from "@/lib/practice-finance/recurring";
import { duplicatesWithinBatch } from "@/lib/vendor/freshbos/expense-duplicates";
import { parseCsv } from "@/lib/vendor/freshbos/csv";

import type { PracticeFinanceApi } from "./api";
import { Notice } from "./bits";
import { ExpenseForm } from "./expense-form";

type ImportRow = { form: ExpenseFormInput; duplicateOf: string | null; selected: boolean; problem: string | null };

function download(name: string, text: string) {
  const blob = new Blob([`\ufeff${text}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function categoryKeyFrom(text: string): string {
  const t = text.trim().toLowerCase();
  const hit = DEFAULT_EXPENSE_CATEGORIES.find((c) => c.key === t || c.label.toLowerCase() === t);
  return hit?.key ?? "other";
}

export function ExpensesPanel({
  api,
  currency,
  taxLabel,
  todayLocal,
  expenses,
  recurring,
  readingEnabled,
  start,
  end,
  onChange,
}: {
  api: PracticeFinanceApi;
  currency: string;
  taxLabel: string;
  todayLocal: string;
  expenses: readonly PracticeExpense[];
  recurring: readonly RecurringExpense[];
  readingEnabled: boolean;
  start: string;
  end: string;
  onChange: (next: { upsert?: PracticeExpense[]; voided?: string }) => void;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [mode, setMode] = useState<{ kind: "list" } | { kind: "add" } | { kind: "edit"; expense: PracticeExpense } | { kind: "import"; rows: ImportRow[] }>({ kind: "list" });
  const [message, setMessage] = useState<string | null>(null);
  const [removing, setRemoving] = useState<PracticeExpense | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return expenses
      .filter(isLive)
      .filter((e) => e.incurredOn >= start && e.incurredOn <= end)
      .filter((e) => !category || e.categoryKey === category)
      .filter((e) => !q || (e.vendor ?? "").toLowerCase().includes(q) || categoryFor(e.categoryKey).label.toLowerCase().includes(q) || (e.notes ?? "").toLowerCase().includes(q))
      .sort((a, b) => b.incurredOn.localeCompare(a.incurredOn) || b.createdAt.localeCompare(a.createdAt));
  }, [expenses, query, category, start, end]);
  const total = visible.reduce((a, e) => a + expenseCostCents(e), 0);

  async function startImport(file: File) {
    const text = await file.text();
    let records: Array<Record<string, string>>;
    try { records = parseCsv(text); } catch (e) { setMessage(e instanceof Error ? e.message : "That file couldn't be read."); return; }
    if (records.length === 0) { setMessage("That file is empty."); return; }
    const pick = (r: Record<string, string>, names: string[]) => {
      const key = Object.keys(r).find((k) => names.includes(k.trim().toLowerCase()));
      return key ? (r[key] ?? "").trim() : "";
    };
    const headers = Object.keys(records[0] ?? {}).map((h) => h.trim().toLowerCase());
    if (!headers.includes("date") || !headers.some((h) => ["total", "amount", "total paid"].includes(h))) { setMessage("The file needs at least Date and Total columns."); return; }
    const forms: ExpenseFormInput[] = records.map((r) => ({
      incurredOn: pick(r, ["date"]), vendor: pick(r, ["vendor", "merchant", "paid to"]), categoryKey: categoryKeyFrom(pick(r, ["category"])),
      total: pick(r, ["total", "amount", "total paid"]), tax: pick(r, ["tax", "tax on receipt"]), taxRecoverable: true, businessUsePercent: "100", paymentMethod: "card", notes: "", receiptId: null, receiptSha256: null,
    }));
    const toCents = (s: string) => Math.round(Number(s.replace(/[$,\s]/g, "")) * 100) || 0;
    const inFile = duplicatesWithinBatch(forms.map((f) => ({ date: f.incurredOn, amountMinor: toCents(f.total), currency, vendor: f.vendor })));
    const rows: ImportRow[] = forms.map((f, i) => {
      const book = expenses.find((e) => isLive(e) && e.incurredOn === f.incurredOn && e.totalCents === toCents(f.total));
      const dupe = book ? `Already in your expenses: ${money(book.totalCents, currency)} ${book.vendor ?? ""} on ${shortDate(book.incurredOn)}` : inFile[i] ? `Repeats row ${(inFile[i]!.index ?? 0) + 2} of the file` : null;
      const problem = !/^\d{4}-\d{2}-\d{2}$/.test(f.incurredOn) ? "Date must be YYYY-MM-DD" : toCents(f.total) <= 0 ? "No total" : null;
      return { form: f, duplicateOf: dupe, selected: !dupe && !problem, problem };
    });
    setMode({ kind: "import", rows });
  }

  if (mode.kind === "add" || mode.kind === "edit") {
    return (
      <div className="flex max-w-[720px] flex-col gap-4">
        <h2 className="text-lg font-semibold">{mode.kind === "edit" ? "Edit expense" : "Add an expense"}</h2>
        <ExpenseForm
          api={api} currency={currency} taxLabel={taxLabel} todayLocal={todayLocal} existing={expenses}
          editing={mode.kind === "edit" ? mode.expense : null} readingEnabled={readingEnabled}
          onCancel={() => setMode({ kind: "list" })}
          onOpenExisting={(e) => setMode({ kind: "edit", expense: e })}
          onSaved={(saved) => { onChange({ upsert: saved }); setMessage(saved.length > 1 ? `Saved ${saved.length} expenses.` : "Expense saved."); setMode({ kind: "list" }); }}
        />
      </div>
    );
  }

  if (mode.kind === "import") {
    const chosen = mode.rows.filter((r) => r.selected && !r.problem);
    return (
      <div className="flex flex-col gap-4">
        <h2 className="text-lg font-semibold">Check the import</h2>
        <p className="text-sm text-fg-muted">Rows that look like expenses you already have start unticked.</p>
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full min-w-[560px] text-sm">
            <thead><tr className="bg-surface-sunken text-left"><th className="px-3 py-2"><span className="sr-only">Import</span></th><th className="px-3 py-2">Date</th><th className="px-3 py-2">Paid to</th><th className="px-3 py-2 text-right">Total</th><th className="px-3 py-2">Check</th></tr></thead>
            <tbody>
              {mode.rows.map((r, i) => (
                <tr key={i} className="border-t border-line">
                  <td className="px-3 py-2"><input type="checkbox" aria-label={`Import row ${i + 2}`} disabled={!!r.problem} checked={r.selected} onChange={(e) => setMode({ kind: "import", rows: mode.rows.map((x, j) => (j === i ? { ...x, selected: e.target.checked } : x)) })} className="h-5 w-5" /></td>
                  <td className="px-3 py-2 tabular-nums">{r.form.incurredOn}</td>
                  <td className="px-3 py-2">{r.form.vendor}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{r.form.total}</td>
                  <td className="px-3 py-2 text-xs text-fg-muted">{r.problem ?? r.duplicateOf ?? "New"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex gap-2">
          <Button variant="primary" disabled={chosen.length === 0} onClick={async () => {
            const r = await api.importExpenses(chosen.map((c) => c.form));
            if (!r.ok) { setMessage(r.message); return; }
            onChange({ upsert: r.created });
            setMessage(`Imported ${r.created.length} expense${r.created.length === 1 ? "" : "s"}.`);
            setMode({ kind: "list" });
          }}>Import {chosen.length} expense{chosen.length === 1 ? "" : "s"}</Button>
          <Button onClick={() => setMode({ kind: "list" })}>Cancel</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={() => { setMessage(null); setMode({ kind: "add" }); }}>Add expense</Button>
        <label className={cx("inline-flex cursor-pointer items-center rounded-md border border-line-strong px-3 text-sm", CONTROL_MIN_TOUCH, FOCUS_RING)}>
          Import CSV
          <input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void startImport(f); }} />
        </label>
        <Button onClick={() => download(`expenses-${start}-to-${end}.csv`, expenseLedgerCsv(visible, (e) => (e.receiptId ? `receipts/${e.incurredOn}-${e.id.slice(0, 8)}` : null)))}>Download CSV</Button>
      </div>
      {message ? <Notice>{message}</Notice> : null}
      <div className="flex flex-wrap gap-2">
        <label className="sr-only" htmlFor="pf-search">Search expenses</label>
        <input id="pf-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by vendor, category or note" className={cx("min-w-[220px] flex-1 rounded-md border border-line-strong bg-surface px-3 text-sm", CONTROL_MIN_TOUCH, FOCUS_RING)} />
        <label className="sr-only" htmlFor="pf-cat">Category</label>
        <select id="pf-cat" value={category} onChange={(e) => setCategory(e.target.value)} className={cx("rounded-md border border-line-strong bg-surface px-3 text-sm", CONTROL_MIN_TOUCH, FOCUS_RING)}>
          <option value="">All categories</option>
          {DEFAULT_EXPENSE_CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
        </select>
      </div>
      <p className="text-sm text-fg-muted">{visible.length} expense{visible.length === 1 ? "" : "s"}, {money(total, currency)} counted in profit and loss</p>
      {visible.length === 0 ? (
        <p className="rounded-lg border border-line bg-surface-sunken px-4 py-6 text-center text-sm text-fg-muted">No expenses match. Add one, or change the period or search.</p>
      ) : (
        <ul className="flex flex-col rounded-lg border border-line">
          {visible.map((e) => (
            <li key={e.id} className="border-t border-line first:border-t-0">
              <div className="flex items-center gap-3 px-4 py-3">
                <button type="button" onClick={() => setMode({ kind: "edit", expense: e })} className={cx("flex min-w-0 flex-1 items-center gap-3 text-left", FOCUS_RING)}>
                  <span className="w-[88px] shrink-0 text-xs tabular-nums text-fg-muted">{shortDate(e.incurredOn)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{e.vendor ?? categoryFor(e.categoryKey).label}</span>
                    <span className="block text-xs text-fg-muted">
                      {categoryFor(e.categoryKey).label}
                      {e.recurringTemplateId ? " · repeats" : ""}
                      {e.receiptId ? " · receipt kept" : ""}
                      {e.businessUsePercent < 100 ? ` · ${e.businessUsePercent}% business` : ""}
                    </span>
                  </span>
                  <span className="text-sm font-medium tabular-nums">{money(e.totalCents, currency)}</span>
                </button>
                <Button size="sm" variant="quiet" aria-label={`Remove ${e.vendor ?? "expense"} on ${shortDate(e.incurredOn)}`} onClick={() => setRemoving(e)}>Remove</Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={removing !== null}
        title="Remove this expense?"
        description="It stays in the history but no longer counts in your books."
        confirmLabel="Remove expense"
        busyLabel="Removing"
        tone="danger"
        pending={removeBusy}
        onCancel={() => setRemoving(null)}
        onConfirm={async () => {
          if (!removing) return;
          setRemoveBusy(true);
          const r = await api.voidExpense(removing.id);
          setRemoveBusy(false);
          if (r.ok) onChange({ voided: removing.id });
          setRemoving(null);
        }}
      />

      {recurring.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold">Repeating expenses</h2>
          <ul className="flex flex-col rounded-lg border border-line">
            {recurring.map((r) => (
              <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-2 border-t border-line px-4 py-2 first:border-t-0 text-sm">
                <span>{r.template.vendor ?? categoryFor(r.template.categoryKey).label} <span className="text-fg-muted">· {RECURRING_FREQUENCIES.find((f) => f.code === r.frequency)?.label ?? r.frequency}</span></span>
                <span className="tabular-nums">{money(r.template.totalCents, currency)} <span className="text-xs text-fg-muted">{r.paused ? "stopped" : r.nextDate ? `next ${shortDate(r.nextDate)}` : ""}</span></span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
