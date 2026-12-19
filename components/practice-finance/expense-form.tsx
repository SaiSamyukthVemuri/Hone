"use client";

import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { fieldControlClass, FieldLabel } from "@/components/ui/field";
import { DEFAULT_EXPENSE_CATEGORIES, PAYMENT_METHODS } from "@/lib/practice-finance/categories";
import { findExpenseDuplicates, type ExpenseDuplicateHit } from "@/lib/practice-finance/duplicates";
import { validateExpense, type ExpenseFormInput, type PracticeExpense } from "@/lib/practice-finance/expense";
import { money, shortDate } from "@/lib/practice-finance/format";
import { reviewFromReceipt } from "@/lib/practice-finance/receipt-capture";
import { RECURRING_FREQUENCIES } from "@/lib/practice-finance/recurring";

import type { PracticeFinanceApi } from "./api";
import { Notice } from "./bits";
import { CameraCaptureButton } from "./vendor/camera-capture";
import { DecimalInput } from "./vendor/decimal-input";

export function blankForm(todayLocal: string): ExpenseFormInput {
  return { incurredOn: todayLocal, vendor: "", categoryKey: "disposables", total: "", tax: "", taxRecoverable: true, businessUsePercent: "100", paymentMethod: "card", notes: "", receiptId: null, receiptSha256: null };
}

export function formFromExpense(e: PracticeExpense): ExpenseFormInput {
  const d = (c: number) => `${Math.trunc(c / 100)}.${String(c % 100).padStart(2, "0")}`;
  return { incurredOn: e.incurredOn, vendor: e.vendor ?? "", categoryKey: e.categoryKey, total: d(e.totalCents), tax: e.taxCents ? d(e.taxCents) : "", taxRecoverable: e.taxRecoverable, businessUsePercent: String(e.businessUsePercent), paymentMethod: e.paymentMethod, notes: e.notes ?? "", receiptId: e.receiptId, receiptSha256: e.receiptSha256 };
}

const READ_MARK = "ring-2 ring-warning-fg/40";

export function ExpenseForm({
  api,
  currency,
  taxLabel,
  todayLocal,
  existing,
  editing,
  readingEnabled,
  onSaved,
  onCancel,
  onOpenExisting,
}: {
  api: PracticeFinanceApi;
  currency: string;
  taxLabel: string;
  todayLocal: string;
  existing: readonly PracticeExpense[];
  editing: PracticeExpense | null;
  readingEnabled: boolean;
  onSaved: (e: PracticeExpense[]) => void;
  onCancel: () => void;
  onOpenExisting: (e: PracticeExpense) => void;
}) {
  const [form, setForm] = useState<ExpenseFormInput>(editing ? formFromExpense(editing) : blankForm(todayLocal));
  const [errors, setErrors] = useState<Partial<Record<keyof ExpenseFormInput, string>>>({});
  const [readFields, setReadFields] = useState<ReadonlyArray<keyof ExpenseFormInput>>([]);
  const [warnings, setWarnings] = useState<readonly string[]>([]);
  const [receiptPreview, setReceiptPreview] = useState<string | null>(null);
  const [receiptStatus, setReceiptStatus] = useState<string | null>(null);
  const [dupes, setDupes] = useState<ExpenseDuplicateHit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [repeat, setRepeat] = useState<{ on: boolean; frequency: string; endDate: string }>({ on: false, frequency: "m", endDate: "" });
  const requestId = useRef<string>(crypto.randomUUID());
  const fileInput = useRef<HTMLInputElement>(null);

  const set = <K extends keyof ExpenseFormInput>(k: K, v: ExpenseFormInput[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    setReadFields((r) => r.filter((x) => x !== k));
  };

  async function onReceipt(file: File) {
    setReceiptStatus("Saving the receipt");
    const r = await api.uploadReceipt(file);
    if (!r.ok) { setReceiptStatus(r.message); return; }
    setReceiptPreview(r.previewUrl);
    const withFile = { ...form, receiptId: r.receiptId, receiptSha256: r.sha256 };
    if (r.read.status === "read") {
      const review = reviewFromReceipt(r.read.fields, currency, withFile);
      setForm(review.form);
      setReadFields(review.readFields);
      setWarnings(review.warnings);
      setReceiptStatus("Receipt saved. Check each highlighted field against the receipt before saving.");
    } else {
      setForm(withFile);
      setReceiptStatus(r.read.status === "off" ? "Receipt saved. Enter the details from it below." : "Receipt saved, but it couldn't be read. Enter the details below.");
    }
  }

  async function save(skipDuplicateCheck: boolean) {
    const v = validateExpense(form, currency, todayLocal);
    if (!v.ok) { setErrors(v.errors); return; }
    setErrors({});
    if (!skipDuplicateCheck) {
      const hits = findExpenseDuplicates({ ...v.draft, ...(editing ? { id: editing.id } : {}) }, existing, { money: (n, c) => money(Math.round(n * 100), c), date: shortDate });
      if (hits.length > 0) { setDupes(hits); return; }
    }
    setDupes(null);
    setBusy(true);
    if (repeat.on && !editing) {
      const r = await api.saveRecurring({ frequency: repeat.frequency, firstDate: form.incurredOn, endDate: repeat.endDate || null, form });
      setBusy(false);
      if (!r.ok) { setWarnings([r.message]); return; }
      onSaved(r.created);
      return;
    }
    const r = await api.saveExpense({ ...(editing ? { id: editing.id } : {}), clientRequestId: requestId.current, form });
    setBusy(false);
    if (!r.ok) { if (r.errors) setErrors(r.errors); if (r.message) setWarnings([r.message]); return; }
    onSaved([r.expense]);
  }

  const mark = (k: keyof ExpenseFormInput) => (readFields.includes(k) ? READ_MARK : "");
  const err = (k: keyof ExpenseFormInput) => (errors[k] ? <span role="alert" className="text-xs text-danger-fg">{errors[k]}</span> : null);

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => { e.preventDefault(); void save(false); }}
      aria-label={editing ? "Edit expense" : "Add expense"}
    >
      <div className="flex flex-col gap-2 rounded-lg border border-dashed border-line-strong p-4">
        <span className="text-sm font-medium">Receipt</span>
        {/* eslint-disable-next-line @next/next/no-img-element -- local object URL preview of the owner's own upload */}
        {receiptPreview ? <img src={receiptPreview} alt="The receipt you added" className="max-h-56 w-fit rounded-md border border-line object-contain" /> : null}
        <div className="flex flex-wrap gap-2">
          <CameraCaptureButton onFile={onReceipt} />
          <Button onClick={() => fileInput.current?.click()}>{form.receiptId ? "Replace receipt" : "Add a photo or PDF"}</Button>
          <input ref={fileInput} type="file" accept="image/*,application/pdf" className="hidden" aria-label="Receipt file" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void onReceipt(f); }} />
        </div>
        {receiptStatus ? <p className="text-xs text-fg-muted" aria-live="polite">{receiptStatus}</p> : null}
        {!readingEnabled ? <p className="text-xs text-fg-muted">The original is kept with the expense. Hone doesn&apos;t read receipts automatically unless you turn it on.</p> : null}
      </div>

      {warnings.map((w) => <Notice key={w} tone="warning">{w}</Notice>)}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <FieldLabel label="Date on receipt" required>
          <input type="date" value={form.incurredOn} max={todayLocal} onChange={(e) => set("incurredOn", e.target.value)} className={fieldControlClass({ className: mark("incurredOn") })} aria-invalid={!!errors.incurredOn} />
          {err("incurredOn")}
        </FieldLabel>
        <FieldLabel label="Paid to">
          <input value={form.vendor} onChange={(e) => set("vendor", e.target.value)} placeholder="For example, Dectro" className={fieldControlClass({ className: mark("vendor") })} />
        </FieldLabel>
        <FieldLabel label="Category" required>
          <select value={form.categoryKey} onChange={(e) => set("categoryKey", e.target.value)} className={fieldControlClass()} aria-invalid={!!errors.categoryKey}>
            {DEFAULT_EXPENSE_CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.label}{c.kind === "equipment" ? " (equipment)" : ""}</option>)}
          </select>
          {err("categoryKey")}
        </FieldLabel>
        <FieldLabel label="How you paid">
          <select value={form.paymentMethod} onChange={(e) => set("paymentMethod", e.target.value)} className={fieldControlClass()}>
            {PAYMENT_METHODS.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
          </select>
        </FieldLabel>
        <FieldLabel label={`Total paid (${currency})`} required>
          <DecimalInput value={form.total} onValueChange={(_n, text) => set("total", text)} placeholder="0.00" className={fieldControlClass({ className: mark("total") })} aria-invalid={!!errors.total} />
          {err("total")}
        </FieldLabel>
        <FieldLabel label={`${taxLabel} on the receipt`} hint="Part of the total. Leave blank if none.">
          <DecimalInput value={form.tax} onValueChange={(_n, text) => set("tax", text)} placeholder="0.00" className={fieldControlClass({ className: mark("tax") })} aria-invalid={!!errors.tax} />
          {err("tax")}
        </FieldLabel>
      </div>

      <details className="rounded-lg border border-line px-4 py-3">
        <summary className="cursor-pointer text-sm font-medium">More options</summary>
        <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={form.taxRecoverable} onChange={(e) => set("taxRecoverable", e.target.checked)} className="mt-0.5 h-5 w-5" />
            <span>I may be able to claim this {taxLabel} back<span className="block text-xs text-fg-muted">Your accountant confirms eligibility.</span></span>
          </label>
          <FieldLabel label="Business use (%)" hint="Lower it when part of this was personal.">
            <input inputMode="numeric" value={form.businessUsePercent} onChange={(e) => set("businessUsePercent", e.target.value)} className={fieldControlClass()} aria-invalid={!!errors.businessUsePercent} />
            {err("businessUsePercent")}
          </FieldLabel>
          <FieldLabel label="Notes" className="sm:col-span-2">
            <textarea value={form.notes} onChange={(e) => set("notes", e.target.value)} rows={2} className={fieldControlClass()} />
          </FieldLabel>
          {!editing ? (
            <div className="flex flex-col gap-2 sm:col-span-2">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={repeat.on} onChange={(e) => setRepeat({ ...repeat, on: e.target.checked })} className="h-5 w-5" />
                This repeats, like rent or insurance
              </label>
              {repeat.on ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <FieldLabel label="How often">
                    <select value={repeat.frequency} onChange={(e) => setRepeat({ ...repeat, frequency: e.target.value })} className={fieldControlClass()}>
                      {RECURRING_FREQUENCIES.map((f) => <option key={f.code} value={f.code}>{f.label}</option>)}
                    </select>
                  </FieldLabel>
                  <FieldLabel label="Last date (optional)">
                    <input type="date" value={repeat.endDate} onChange={(e) => setRepeat({ ...repeat, endDate: e.target.value })} className={fieldControlClass()} />
                  </FieldLabel>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </details>

      {dupes ? (
        <div role="alertdialog" aria-labelledby="pf-dupe-title" className="flex flex-col gap-2 rounded-lg border border-warning-fg/25 bg-warning-surface p-4 text-warning-fg">
          <p id="pf-dupe-title" className="font-semibold">{dupes[0]!.headline}</p>
          <p className="text-sm">Why: {dupes[0]!.reasons.join(" · ")} ({dupes[0]!.score}% match).</p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setDupes(null)}>Cancel</Button>
            <Button onClick={() => onOpenExisting(dupes[0]!.expense)}>Open existing</Button>
            <Button variant="primary" onClick={() => void save(true)}>Save anyway</Button>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" pending={busy} busyLabel="Saving">{editing ? "Save changes" : "Save expense"}</Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
