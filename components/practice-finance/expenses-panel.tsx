"use client";

import { memo, useCallback, useMemo, useState } from "react";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { cx, CONTROL_MIN_TOUCH, FOCUS_RING } from "@/components/ui/control-base";
import { fieldControlClass } from "@/components/ui/field";
import { StatusPill } from "@/components/ui/status-pill";
import { expenseLedgerCsv } from "@/lib/practice-finance/accountant-export";
import { categoryFor, pickableCategories, type CategorySet } from "@/lib/practice-finance/categories";
import type { InboxReceipt } from "@/lib/practice-finance/data";
import { expenseParts, isLive, type PracticeExpense } from "@/lib/practice-finance/expense";
import { money, shortDate } from "@/lib/practice-finance/format";
import { currencyLabel } from "@/lib/practice-finance/money-text";
import type { RecurringExpense } from "@/lib/practice-finance/recurring";
import { RECURRING_FREQUENCIES } from "@/lib/practice-finance/recurring";
import { countsPart, type StripeFeeBook } from "@/lib/practice-finance/stripe-fees";

import type { PracticeFinanceApi } from "./api";
import { Notice } from "./bits";

function download(name: string, text: string) {
  const blob = new Blob([`\ufeff${text}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ExpensesPanel({
  api, stripeFees = null, currency, expenses, recurring, categories, start, end, onChange, onEdit, inbox, onUseReceipt, onDiscarded,
}: {
  api: PracticeFinanceApi;
  stripeFees?: StripeFeeBook | null;
  currency: string;
  expenses: readonly PracticeExpense[];
  recurring: readonly RecurringExpense[];
  categories: CategorySet;
  start: string;
  end: string;
  onChange: (next: { upsert?: PracticeExpense[]; voided?: string }) => void;
  onEdit: (e: PracticeExpense) => void;
  inbox: readonly InboxReceipt[];
  onUseReceipt: (r: InboxReceipt) => void;
  onDiscarded: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [receipts, setReceipts] = useState<"" | "missing" | "kept">("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [bulkTo, setBulkTo] = useState("");
  const [message, setMessage] = useState<{ tone: "info" | "warning"; text: string } | null>(null);
  const [removing, setRemoving] = useState<PracticeExpense | null>(null);
  const [discarding, setDiscarding] = useState<InboxReceipt | null>(null);
  const [busy, setBusy] = useState(false);
  const label = (k: string) => categoryFor(k, categories).label;

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return expenses
      .filter(isLive)
      .filter((e) => e.incurredOn >= start && e.incurredOn <= end)
      .filter((e) => !category || expenseParts(e, categories).some((p) => p.categoryKey === category))
      .filter((e) => !receipts || (receipts === "missing" ? e.receiptId === null : e.receiptId !== null))
      .filter((e) => !q || [e.vendor, e.description, e.notes, label(e.categoryKey)].some((t) => (t ?? "").toLowerCase().includes(q)))
      .sort((a, b) => b.incurredOn.localeCompare(a.incurredOn) || b.createdAt.localeCompare(a.createdAt));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- label derives from categories, already listed
  }, [expenses, query, category, receipts, start, end, categories]);
  const counted = visible.reduce((a, e) => a + expenseParts(e, categories).filter((p) => p.kind === "operating" && countsPart(e, p, stripeFees) && (!category || p.categoryKey === category)).reduce((x, p) => x + p.costCents, 0), 0);
  const missing = visible.filter((e) => e.receiptId === null).length;
  const toggle = useCallback((id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const splitSelected = visible.filter((e) => selected.has(e.id) && e.lines && e.lines.length >= 2).length;

  return (
    <div className="flex flex-col gap-4">
      {inbox.length ? (
        <section className="flex flex-col gap-2 rounded-xl border border-warning-fg/25 bg-warning-surface p-4" aria-label="Receipt inbox">
          <h2 className="text-sm font-semibold text-warning-fg">Receipt inbox: {inbox.length} waiting</h2>
          <p className="text-xs text-warning-fg">Receipts you saved for later. Turn each into an expense, or remove it.</p>
          <ul className="flex flex-col gap-1">
            {inbox.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-md bg-surface px-3 py-2 text-sm">
                <span className="min-w-0 flex-1">{r.contentType === "application/pdf" ? "PDF" : "Photo"} saved {shortDate(r.uploadedAt.slice(0, 10))}</span>
                <Button size="sm" variant="primary" onClick={() => onUseReceipt(r)}>Add details</Button>
                <Button size="sm" variant="quiet" aria-label={`Remove receipt saved ${shortDate(r.uploadedAt.slice(0, 10))}`} onClick={() => setDiscarding(r)}>Remove</Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <label className="sr-only" htmlFor="pf-search">Search expenses</label>
        <input id="pf-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search vendor, description or note" className={cx("min-w-[200px] flex-1 rounded-md border border-line-strong bg-surface px-3 text-sm", CONTROL_MIN_TOUCH, FOCUS_RING)} />
        <label className="sr-only" htmlFor="pf-cat">Category</label>
        <select id="pf-cat" value={category} onChange={(e) => setCategory(e.target.value)} className={cx("rounded-md border border-line-strong bg-surface px-3 text-sm", CONTROL_MIN_TOUCH, FOCUS_RING)}>
          <option value="">All categories</option>
          {categories.filter((c) => c.kind !== "income" && c.mergedInto === null).map((c) => <option key={c.key} value={c.key}>{c.label}{c.archived ? " (archived)" : ""}</option>)}
        </select>
        <label className="sr-only" htmlFor="pf-receipts">Receipts</label>
        <select id="pf-receipts" value={receipts} onChange={(e) => setReceipts(e.target.value as typeof receipts)} className={cx("rounded-md border border-line-strong bg-surface px-3 text-sm", CONTROL_MIN_TOUCH, FOCUS_RING)}>
          <option value="">With or without receipt</option>
          <option value="missing">Missing a receipt</option>
          <option value="kept">Receipt kept</option>
        </select>
        <Button onClick={() => download(`expenses-${start}-to-${end}.csv`, expenseLedgerCsv(visible, (e) => (e.receiptId ? `receipts/${e.incurredOn}-${e.id.slice(0, 8)}` : null), categories, stripeFees))}>Download CSV</Button>
      </div>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      <p className="text-sm text-fg-muted">{visible.length} expense{visible.length === 1 ? "" : "s"}, {money(counted, currency)} in operating costs{missing ? `. ${missing} without a receipt.` : "."}</p>

      {selected.size > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-sunken p-3 text-sm" role="region" aria-label="Change selected expenses">
          <span>{selected.size} selected</span>
          <label className="sr-only" htmlFor="pf-bulk">New category</label>
          <select id="pf-bulk" value={bulkTo} onChange={(e) => setBulkTo(e.target.value)} className={fieldControlClass({ className: "w-auto" })}>
            <option value="">Move to category</option>
            {pickableCategories(categories).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
          </select>
          <Button size="sm" variant="primary" pending={busy} disabled={!bulkTo} onClick={async () => {
            setBusy(true);
            const r = await api.bulkCategorize([...selected], bulkTo);
            setBusy(false);
            if (!r.ok) { setMessage({ tone: "warning", text: r.message }); return; }
            onChange({ upsert: r.updated });
            setMessage({ tone: "info", text: `Moved ${r.updated.length} expense${r.updated.length === 1 ? "" : "s"} to ${label(bulkTo)}.${splitSelected ? ` ${splitSelected} split receipt${splitSelected === 1 ? " was" : "s were"} left as they are.` : ""}` });
            setSelected(new Set());
          }}>Apply</Button>
          <Button size="sm" variant="quiet" onClick={() => setSelected(new Set())}>Clear</Button>
        </div>
      ) : null}

      {visible.length === 0 ? (
        <p className="rounded-lg border border-line bg-surface-sunken px-4 py-6 text-center text-sm text-fg-muted">No expenses match. Add one, or change the period or filters.</p>
      ) : (
        <ul className="flex flex-col rounded-lg border border-line">
          {visible.map((e) => (
            <ExpenseRow
              key={e.id}
              expense={e}
              stripeFees={stripeFees}
              categories={categories}
              currency={currency}
              checked={selected.has(e.id)}
              onToggle={toggle}
              onEdit={onEdit}
              onRemove={setRemoving}
            />
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={removing !== null} title="Remove this expense?" description="It stays in the history but no longer counts in your books." confirmLabel="Remove expense" busyLabel="Removing" tone="danger" pending={busy}
        onCancel={() => setRemoving(null)}
        onConfirm={async () => {
          if (!removing) return;
          setBusy(true);
          const r = await api.voidExpense(removing.id);
          setBusy(false);
          if (r.ok) onChange({ voided: removing.id });
          setRemoving(null);
        }}
      />
      <ConfirmDialog
        open={discarding !== null} title="Remove this receipt?" description="The file is deleted from Hone's private storage. This can't be undone." confirmLabel="Remove receipt" tone="danger" pending={busy}
        onCancel={() => setDiscarding(null)}
        onConfirm={async () => {
          if (!discarding) return;
          setBusy(true);
          const r = await api.discardReceipt(discarding.id);
          setBusy(false);
          if (r.ok) onDiscarded(discarding.id); else setMessage({ tone: "warning", text: r.message });
          setDiscarding(null);
        }}
      />

      {recurring.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold">Repeating expenses</h2>
          <ul className="flex flex-col rounded-lg border border-line">
            {recurring.map((r) => (
              <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-2 border-t border-line px-4 py-2 text-sm first:border-t-0">
                <span>{r.template.vendor ?? label(r.template.categoryKey)} <span className="text-fg-muted">· {RECURRING_FREQUENCIES.find((f) => f.code === r.frequency)?.label ?? r.frequency}</span></span>
                <span className="tabular-nums">{money(r.template.totalCents, currency)} <span className="text-xs text-fg-muted">{r.paused ? "stopped" : r.nextDate ? `next ${shortDate(r.nextDate)}` : ""}</span></span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

const ExpenseRow = memo(function ExpenseRow({
  expense: e, stripeFees, categories, currency, checked, onToggle, onEdit, onRemove,
}: {
  expense: PracticeExpense;
  stripeFees: StripeFeeBook | null;
  categories: CategorySet;
  currency: string;
  checked: boolean;
  onToggle: (id: string) => void;
  onEdit: (expense: PracticeExpense) => void;
  onRemove: (expense: PracticeExpense) => void;
}) {
  const label = (key: string) => categoryFor(key, categories).label;
  return (
    <li className="flex items-center gap-2 border-t border-line px-3 py-2.5 first:border-t-0">
      <input type="checkbox" aria-label={`Select ${e.vendor ?? label(e.categoryKey)} on ${shortDate(e.incurredOn)}`} checked={checked} onChange={() => onToggle(e.id)} className="h-5 w-5 shrink-0" />
      <button type="button" onClick={() => onEdit(e)} className={cx("flex min-w-0 flex-1 items-center gap-3 text-left", FOCUS_RING)}>
        <span className="hidden w-[88px] shrink-0 text-xs tabular-nums text-fg-muted sm:block">{shortDate(e.incurredOn)}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{e.vendor ?? e.description ?? label(e.categoryKey)}</span>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-fg-muted">
            <span className="sm:hidden">{shortDate(e.incurredOn)}</span>
            <span>{e.lines && e.lines.length >= 2 ? `Split: ${e.lines.map((l) => label(l.categoryKey)).join(", ")}` : label(e.categoryKey)}</span>
            {e.description && e.vendor ? <span className="truncate">{e.description}</span> : null}
            {expenseParts(e, categories).every((p) => countsPart(e, p, stripeFees)) ? null : e.stripeFeeOverlap === "same" ? <span>already in Stripe&apos;s records, not added</span> : <StatusPill tone="warning">Not added: check in Profit and loss</StatusPill>}
            {e.recurringTemplateId ? <span>repeats</span> : null}
            {e.businessUsePercent < 100 ? <span>{e.businessUsePercent}% business</span> : null}
            {e.receiptId ? <span>receipt kept</span> : <StatusPill tone="warning">No receipt</StatusPill>}
          </span>
        </span>
        <span className="text-right text-sm font-medium tabular-nums">
          {e.currency.toUpperCase() === currency.toUpperCase() ? money(e.totalCents, currency) : `${e.totalCents < 0 ? "-" : ""}${currencyLabel(e.currency)}${(Math.abs(e.totalCents) / 100).toFixed(2)}`}
          {e.totalCents < 0 ? <span className="block text-xs font-normal text-fg-muted">Refund</span> : null}
          {e.originalCurrency && e.originalAmountCents ? <span className="block text-xs font-normal text-fg-muted">Receipt: {currencyLabel(e.originalCurrency)}{(Math.abs(e.originalAmountCents) / 100).toFixed(2)}</span> : null}
        </span>
      </button>
      <Button size="sm" variant="quiet" aria-label={`Remove ${e.vendor ?? "expense"} on ${shortDate(e.incurredOn)}`} onClick={() => onRemove(e)}>Remove</Button>
    </li>
  );
});
