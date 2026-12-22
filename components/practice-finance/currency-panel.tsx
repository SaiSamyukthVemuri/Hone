"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { fieldControlClass } from "@/components/ui/field";
import type { CurrencyCheck, CurrencyMismatch } from "@/lib/practice-finance/currency";
import { mismatchSummary } from "@/lib/practice-finance/currency";
import type { PracticeExpense } from "@/lib/practice-finance/expense";
import { shortDate } from "@/lib/practice-finance/format";
import type { ExternalIncome } from "@/lib/practice-finance/income";
import { currencyLabel } from "@/lib/practice-finance/money-text";

import type { PracticeFinanceApi } from "./api";
import { Notice } from "./bits";

export function CurrencyReconcile({ api, check, onExpense, onIncome, onRecurring, onGoBudgets }: {
  api: PracticeFinanceApi;
  check: CurrencyCheck;
  onExpense: (e: PracticeExpense) => void;
  onIncome: (i: ExternalIncome) => void;
  onRecurring: (id: string, amount: string) => void;
  onGoBudgets: () => void;
}) {
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  if (check.status === "ok") return null;
  if (check.status === "missing") return <Notice tone="warning">{mismatchSummary(check)}</Notice>;

  async function save(m: CurrencyMismatch) {
    if (m.kind === "budgets") return;
    setBusy(m.id);
    const r = await api.reconcileCurrency({ kind: m.kind, id: m.id, amount: amounts[m.id] ?? "" });
    setBusy(null);
    if (!r.ok) { setErrors({ ...errors, [m.id]: r.message }); return; }
    if (r.expense) onExpense(r.expense);
    if (r.income) onIncome(r.income);
    if (m.kind === "recurring") onRecurring(m.id, amounts[m.id] ?? "");
  }

  return (
    <section aria-labelledby="currency-reconcile" className="flex flex-col gap-3 rounded-lg border border-warning-fg/40 bg-warning-surface p-4">
      <h2 id="currency-reconcile" className="text-sm font-semibold">Reports are paused until these are in {check.currency}</h2>
      <p className="text-sm">{mismatchSummary(check)} Enter what your bank actually charged or paid in {check.currency}. The original amount is kept with it, and no exchange rate is assumed.</p>
      <ul className="flex flex-col gap-2">
        {check.mismatches.map((m) => (
          <li key={`${m.kind}-${m.id}`} className="flex flex-wrap items-end gap-3 rounded-md bg-surface p-3 text-sm">
            <span className="min-w-[180px] flex-1">
              <span className="block font-medium">{m.label}</span>
              <span className="block text-xs text-fg-muted">{m.date ? `${shortDate(m.date)} · ` : ""}{m.kind === "budgets" ? `Set in ${m.currency}` : `${m.cents < 0 ? "-" : ""}${currencyLabel(m.currency)}${(Math.abs(m.cents) / 100).toFixed(2)}`}</span>
            </span>
            {m.kind === "budgets" ? <Button size="sm" onClick={onGoBudgets}>Set budgets in {check.currency}</Button> : (
              <>
                <label className="flex flex-col gap-1 text-xs">Amount in {check.currency}
                  <input inputMode="decimal" value={amounts[m.id] ?? ""} onChange={(e) => setAmounts({ ...amounts, [m.id]: e.target.value })} aria-invalid={errors[m.id] ? true : undefined} className={fieldControlClass()} />
                </label>
                <Button size="sm" variant="primary" pending={busy === m.id} busyLabel="Saving" onClick={() => void save(m)}>Save</Button>
                {errors[m.id] ? <span className="w-full text-xs text-danger-fg" role="alert">{errors[m.id]}</span> : null}
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
