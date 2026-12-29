"use client";

import { useMemo, useRef, useState } from "react";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { fieldControlClass, FieldLabel } from "@/components/ui/field";
import { incomeChoices, resolveCategory, type CategorySet } from "@/lib/practice-finance/categories";
import { money, shortDate } from "@/lib/practice-finance/format";
import type { ExternalIncome, ExternalIncomeInput } from "@/lib/practice-finance/income";
import { currencyLabel, KNOWN_CURRENCIES } from "@/lib/practice-finance/money-text";

import type { PracticeFinanceApi } from "./api";
import { Notice } from "./bits";
import { CategoryPicker } from "./expense-form";

export function IncomePanel({ api, categories, onCategories, income, currency, taxLabel, todayLocal, honeRevenueFrom, onChange }: {
  api: PracticeFinanceApi; categories: CategorySet; onCategories: (s: CategorySet) => void; income: readonly ExternalIncome[]; currency: string; taxLabel: string; todayLocal: string; honeRevenueFrom: string | null;
  onChange: (next: { upsert?: ExternalIncome; voided?: string }) => void;
}) {
  const blank: ExternalIncomeInput = { receivedOn: todayLocal, categoryKey: incomeChoices(categories).find((c) => c.key === "retail")?.key ?? incomeChoices(categories).find((c) => c.key !== "electrolysis")?.key ?? "", amount: "", tax: "", description: "" };
  const [form, setForm] = useState(blank);
  const [errors, setErrors] = useState<Partial<Record<keyof ExternalIncomeInput, string>>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ExternalIncome | null>(null);
  const req = useRef<{ id: string; draft: string } | null>(null);
  const saving = useRef(false);
  const [pending, setPending] = useState(false);
  const history = useMemo(() => {
    const live = income
      .filter((i) => i.voidedAt === null)
      .sort((a, b) => b.receivedOn.localeCompare(a.receivedOn));
    return live.length ? (
      <ul className="flex flex-col rounded-lg border border-line">
        {live.map((i) => (
          <li key={i.id} className="flex items-center gap-3 border-t border-line px-4 py-2.5 text-sm first:border-t-0">
            <span className="w-[92px] shrink-0 text-xs tabular-nums text-fg-muted">{shortDate(i.receivedOn)}</span>
            <span className="min-w-0 flex-1"><span className="block truncate font-medium">{i.description ?? "Income"}</span><span className="block text-xs text-fg-muted">{resolveCategory(i.categoryKey, categories).label}{i.importBatchId ? " · imported" : ""}</span></span>
            <span className="text-right tabular-nums">{money(i.amountCents, i.currency)}{i.originalCurrency && i.originalAmountCents ? <span className="block text-xs text-fg-muted">{currencyLabel(i.originalCurrency)}{(Math.abs(i.originalAmountCents) / 100).toFixed(2)}</span> : null}</span>
            <Button size="sm" variant="quiet" aria-label={`Remove income on ${shortDate(i.receivedOn)}`} onClick={() => setRemoving(i)}>Remove</Button>
          </li>
        ))}
      </ul>
    ) : <p className="rounded-lg bg-surface-sunken px-4 py-6 text-center text-sm text-fg-muted">No income recorded outside Hone.</p>;
  }, [income, categories]);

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
          const r = await api.saveIncome({ clientRequestId: req.current.id, form });
          if (!r.ok) { setErrors(r.errors ?? {}); setMsg(r.message ?? null); return; }
          req.current = null;
          setErrors({}); setForm(blank); setMsg("Income saved."); onChange({ upsert: r.income });
        } catch {
          setMsg("Could not confirm the save. Retry without changing the entry or check your income list.");
        } finally {
          saving.current = false;
          setPending(false);
        }
      }}>
        <fieldset disabled={pending} aria-busy={pending} className="grid min-w-0 grid-cols-1 gap-3 rounded-lg border border-line p-4 sm:grid-cols-2">
        <FieldLabel label="Date received" required><input type="date" max={todayLocal} value={form.receivedOn} onChange={(e) => setForm({ ...form, receivedOn: e.target.value })} className={fieldControlClass()} />{errors.receivedOn ? <span role="alert" className="text-xs text-danger-fg">{errors.receivedOn}</span> : null}</FieldLabel>
        <CategoryPicker income label="Income category" api={api} categories={categories} onCategories={onCategories}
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
        <FieldLabel label={form.foreignCurrency ? `Amount that reached your bank (${currency})` : `Amount ${form.refund ? "refunded" : "received"} (${currency})`} required><input inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} className={fieldControlClass()} />{errors.amount ? <span role="alert" className="text-xs text-danger-fg">{errors.amount}</span> : null}</FieldLabel>
        <FieldLabel label={`${taxLabel} included`} hint="Leave blank if none."><input inputMode="decimal" value={form.tax} onChange={(e) => setForm({ ...form, tax: e.target.value })} className={fieldControlClass()} />{errors.tax ? <span role="alert" className="text-xs text-danger-fg">{errors.tax}</span> : null}</FieldLabel>
        <FieldLabel label="Description" className="sm:col-span-2"><input value={form.description} maxLength={300} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="For example, aftercare products" className={fieldControlClass()} /></FieldLabel>
        <div className="sm:col-span-2"><Button type="submit" variant="primary" pending={pending} busyLabel="Saving income">Save income</Button></div>
        </fieldset>
      </form>
      {msg ? <Notice>{msg}</Notice> : null}
      {history}
      <ConfirmDialog open={removing !== null} title="Remove this income?" description="It stays in the history but no longer counts in your books." confirmLabel="Remove income" tone="danger" onCancel={() => setRemoving(null)} onConfirm={async () => {
        if (!removing) return;
        const r = await api.voidIncome(removing.id);
        if (r.ok) onChange({ voided: removing.id }); else setMsg(r.message);
        setRemoving(null);
      }} />
    </div>
  );
}
