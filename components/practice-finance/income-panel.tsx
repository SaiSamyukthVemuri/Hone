"use client";

import { useMemo, useRef, useState } from "react";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { fieldControlClass, FieldLabel } from "@/components/ui/field";
import { incomeChoices, resolveCategory, type CategorySet } from "@/lib/practice-finance/categories";
import { decimal, money, shortDate } from "@/lib/practice-finance/format";
import type { ExternalIncome, ExternalIncomeInput } from "@/lib/practice-finance/income";
import { currencyLabel, KNOWN_CURRENCIES } from "@/lib/practice-finance/money-text";

import type { PracticeFinanceApi } from "./api";
import { Notice } from "./bits";
import { CategoryPicker } from "./expense-form";

function editForm(row: ExternalIncome): ExternalIncomeInput {
  return {
    receivedOn: row.receivedOn, categoryKey: row.categoryKey, description: row.description ?? "",
    refund: row.amountCents < 0, amount: decimal(Math.abs(row.amountCents)),
    tax: row.taxCents ? decimal(Math.abs(row.taxCents)) : "",
    foreignCurrency: row.originalCurrency ?? "",
    foreignAmount: row.originalAmountCents ? decimal(Math.abs(row.originalAmountCents)) : "",
  };
}

export function IncomePanel({ api, categories, onCategories, income, currency, taxLabel, todayLocal, honeRevenueFrom, onChange }: {
  api: PracticeFinanceApi; categories: CategorySet; onCategories: (s: CategorySet) => void; income: readonly ExternalIncome[]; currency: string; taxLabel: string; todayLocal: string; honeRevenueFrom: string | null;
  onChange: (next: { upsert?: ExternalIncome; voided?: string }) => void;
}) {
  const blank: ExternalIncomeInput = { receivedOn: todayLocal, categoryKey: incomeChoices(categories).find((c) => c.key === "retail")?.key ?? incomeChoices(categories).find((c) => c.key !== "electrolysis")?.key ?? "", amount: "", tax: "", description: "" };
  const [newForm, setNewForm] = useState(blank);
  const [editing, setEditing] = useState<{ original: ExternalIncome; form: ExternalIncomeInput } | null>(null);
  const form = editing?.form ?? newForm;
  const setForm = (next: ExternalIncomeInput) => editing ? setEditing({ ...editing, form: next }) : setNewForm(next);
  const amountInput = useRef<HTMLInputElement>(null);
  const [errors, setErrors] = useState<Partial<Record<keyof ExternalIncomeInput, string>>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ExternalIncome | null>(null);
  const createRequest = useRef<{ id: string; draft: string } | null>(null);
  const editRequest = useRef<{ id: string; draft: string } | null>(null);
  const req = editing ? editRequest : createRequest;
  const saving = useRef(false);
  const [pending, setPending] = useState(false);
  const history = useMemo(() => {
    const live = income
      .filter((i) => i.voidedAt === null)
      .sort((a, b) => b.receivedOn.localeCompare(a.receivedOn));
    return live.length ? (
      <ul className="flex flex-col rounded-lg border border-line">
        {live.map((i) => (
          <li key={i.id} className="grid grid-cols-[1fr_auto] items-center gap-2 border-t border-line px-4 sm:flex sm:gap-3 py-2.5 text-sm first:border-t-0">
            <span className="col-span-2 shrink-0 text-xs sm:w-[92px] tabular-nums text-fg-muted">{shortDate(i.receivedOn)}</span>
            <span className="min-w-0 flex-1"><span className="block truncate font-medium">{i.description ?? "Income"}</span><span className="block text-xs text-fg-muted">{resolveCategory(i.categoryKey, categories).label}{i.importBatchId ? " · imported" : ""}</span></span>
            <span className="text-right tabular-nums">{money(i.amountCents, i.currency)}{i.originalCurrency && i.originalAmountCents ? <span className="block text-xs text-fg-muted">{currencyLabel(i.originalCurrency)}{(Math.abs(i.originalAmountCents) / 100).toFixed(2)}</span> : null}</span>
            <div className="col-span-2 flex justify-end">
              <Button size="sm" variant="quiet" disabled={i.currency !== currency} aria-label={`Edit income on ${shortDate(i.receivedOn)}`} onClick={() => {
                editRequest.current = null;
                setEditing({ original: i, form: editForm(i) });
                setErrors({}); setMsg(null);
                amountInput.current?.focus();
              }}>Edit</Button>
              <Button size="sm" variant="quiet" aria-label={`Remove income on ${shortDate(i.receivedOn)}`} onClick={() => setRemoving(i)}>Remove</Button>
            </div>
          </li>
        ))}
      </ul>
    ) : <p className="rounded-lg bg-surface-sunken px-4 py-6 text-center text-sm text-fg-muted">No income recorded outside Hone.</p>;
  }, [income, categories, currency]);

  return (
    <div className="flex max-w-[760px] flex-col gap-4">
      <p className="text-sm text-fg-muted">Record money that didn&apos;t go through Hone, such as retail sales or treatments from before you used Hone.{honeRevenueFrom ? ` Treatment payments from ${shortDate(honeRevenueFrom)} on are already in Hone Statements, so they can't be added here.` : ""}</p>
      <form onSubmit={async (e) => {
        e.preventDefault();
        if (saving.current) return;
        saving.current = true;
        setPending(true);
        const draft = JSON.stringify(form);
        if (req.current?.draft !== draft) req.current = { id: crypto.randomUUID(), draft };
        try {
          const r = await api.saveIncome(editing
            ? { form, correction: { original: editing.original, requestId: req.current.id } }
            : { form, clientRequestId: req.current.id });
          if (!r.ok) { setErrors(r.errors ?? {}); setMsg(r.message ?? null); return; }
          req.current = null;
          setErrors({});
          if (editing) setEditing(null); else setNewForm(blank);
          setMsg(editing ? "Income updated." : "Income saved.");
          onChange({ upsert: r.income, voided: editing?.original.id });
        } catch {
          setMsg("Could not confirm the save. Retry without changing the entry or check your income list.");
        } finally {
          saving.current = false;
          setPending(false);
        }
      }}>
        <fieldset disabled={pending} aria-busy={pending} className="grid min-w-0 grid-cols-1 gap-3 rounded-lg border border-line p-4 sm:grid-cols-2">
        {editing ? <legend className="px-1 text-sm font-medium">Edit income</legend> : null}
        <FieldLabel label="Date received" required><input type="date" max={todayLocal} value={form.receivedOn} onChange={(e) => setForm({ ...form, receivedOn: e.target.value })} className={fieldControlClass()} />{errors.receivedOn ? <span role="alert" className="text-xs text-danger-fg">{errors.receivedOn}</span> : null}</FieldLabel>
        <CategoryPicker key={editing?.original.id ?? "new"} income label="Income category" api={api} categories={categories} onCategories={onCategories}
          value={form.categoryKey} onChange={(categoryKey) => setForm({ ...form, categoryKey })} error={errors.categoryKey} />
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={form.refund === true} onChange={(e) => setForm({ ...form, refund: e.target.checked })} className="h-5 w-5" />This is a refund I gave back</label>
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={Boolean(form.foreignCurrency)} onChange={(e) => setForm({ ...form, foreignCurrency: e.target.checked ? (currency === "USD" ? "CAD" : "USD") : "", foreignAmount: "" })} className="h-5 w-5" />Paid in another currency</label>
        {form.foreignCurrency ? (
          <FieldLabel label="Amount in the other currency" hint="Kept with the record. Enter what reached your bank below.">
            <span className="flex gap-2">
              <select aria-label="Currency" value={form.foreignCurrency} onChange={(e) => setForm({ ...form, foreignCurrency: e.target.value })} className={fieldControlClass()}>{KNOWN_CURRENCIES.filter((c) => c !== currency).map((c) => <option key={c} value={c}>{c}</option>)}</select>
              <input inputMode="decimal" aria-label="Amount in the other currency" value={form.foreignAmount ?? ""} onChange={(e) => setForm({ ...form, foreignAmount: e.target.value })} className={fieldControlClass()} />
            </span>
          </FieldLabel>
        ) : null}
        <FieldLabel label={form.foreignCurrency ? `Amount that reached your bank (${currency})` : `Amount ${form.refund ? "refunded" : "received"} (${currency})`} required><input ref={amountInput} inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} className={fieldControlClass()} />{errors.amount ? <span role="alert" className="text-xs text-danger-fg">{errors.amount}</span> : null}</FieldLabel>
        <FieldLabel label={`${taxLabel} included`} hint="Leave blank if none."><input inputMode="decimal" value={form.tax} onChange={(e) => setForm({ ...form, tax: e.target.value })} className={fieldControlClass()} />{errors.tax ? <span role="alert" className="text-xs text-danger-fg">{errors.tax}</span> : null}</FieldLabel>
        <FieldLabel label="Description" className="sm:col-span-2"><input value={form.description} maxLength={300} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="For example, aftercare products" className={fieldControlClass()} /></FieldLabel>
        <div className="flex gap-2 sm:col-span-2">
          <Button type="submit" variant="primary" pending={pending} busyLabel="Saving income">{editing ? "Save changes" : "Save income"}</Button>
          {editing ? <Button type="button" variant="quiet" onClick={() => {
            setEditing(null); setErrors({}); setMsg(null);
          }}>Cancel</Button> : null}
        </div>
        </fieldset>
      </form>
      {msg ? <Notice>{msg}</Notice> : null}
      <fieldset aria-label="Recorded income" disabled={pending || !!editing} className="min-w-0">{history}</fieldset>
      <ConfirmDialog open={removing !== null} title="Remove this income?" description="It stays in the history but no longer counts in your books." confirmLabel="Remove income" tone="danger" onCancel={() => setRemoving(null)} onConfirm={async () => {
        if (!removing) return;
        const r = await api.voidIncome(removing.id);
        if (r.ok) onChange({ voided: removing.id }); else setMsg(r.message);
        setRemoving(null);
      }} />
    </div>
  );
}
