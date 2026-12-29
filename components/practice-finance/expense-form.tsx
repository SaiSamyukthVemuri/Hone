"use client";

import { useLayoutEffect, useRef, useState } from "react";

import { DocumentReview } from "@/components/document-review/DocumentReview";
import { Button } from "@/components/ui/button";
import { fieldControlClass, FieldLabel } from "@/components/ui/field";
import { createCategory, incomeChoices, KIND_LABEL, PAYMENT_METHODS, pickableCategories, type CategorySet, type ExpenseKind } from "@/lib/practice-finance/categories";
import { findExpenseDuplicates, type ExpenseDuplicateHit } from "@/lib/practice-finance/duplicates";
import { canRecoverTax, validateExpense, type ExpenseFormInput, type LineInput, type PracticeExpense, type TaxPolicy } from "@/lib/practice-finance/expense";
import { money, shortDate } from "@/lib/practice-finance/format";
import { KNOWN_CURRENCIES } from "@/lib/practice-finance/money-text";
import { reviewFromReceipt } from "@/lib/practice-finance/receipt-capture";
import { recurringDatesValid, RECURRING_FREQUENCIES } from "@/lib/practice-finance/recurring";
import { normalizeReceipt } from "@/lib/vendor/freshbos/receipt-normalize";

import type { PracticeFinanceApi } from "./api";
import { Notice } from "./bits";
import { ReceiptPreview } from "./receipt-preview";
import { CameraCaptureButton } from "./vendor/camera-capture";
import { DecimalInput } from "./vendor/decimal-input";

export function blankForm(todayLocal: string, categoryKey = "supplies"): ExpenseFormInput {
  return { incurredOn: todayLocal, vendor: "", categoryKey, total: "", tax: "", taxRecoverable: true, businessUsePercent: "100", paymentMethod: "card", notes: "", description: "", lines: [], receiptId: null, receiptSha256: null };
}

const d2 = (c: number) => `${Math.trunc(c / 100)}.${String(c % 100).padStart(2, "0")}`;

export function CategoryPicker({ value, onChange, categories, onCategories, api, error, income = false, label = "Category" }: { income?: boolean; value: string; onChange: (key: string) => void; categories: CategorySet; onCategories: (s: CategorySet) => void; api: PracticeFinanceApi; error?: string; label?: string }) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ExpenseKind>("operating");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const live = income ? incomeChoices(categories) : pickableCategories(categories);
  async function create() {
    const c = createCategory(categories, name, income ? "income" : kind);
    if (!c.ok) { setProblem(c.message); return; }
    setBusy(true);
    const r = await api.saveCategories(c.set);
    setBusy(false);
    if (!r.ok) { setProblem(r.message); return; }
    onCategories(r.set);
    onChange(c.key!);
    setAdding(false); setName(""); setProblem(null);
  }
  return (
    <div className="flex flex-col gap-1.5">
      <FieldLabel label={label} required>
        <select value={value} onChange={(e) => (e.target.value === "__new" ? setAdding(true) : onChange(e.target.value))} className={fieldControlClass()} aria-invalid={!!error}>
          {!live.some((x) => x.key === value) ? <option value={value} disabled>Choose a category</option> : null}
          {live.map((c) => <option key={c.key} value={c.key}>{c.label}{!income && c.kind !== "operating" ? ` (${KIND_LABEL[c.kind].toLowerCase()})` : ""}</option>)}
          <option value="__new">+ New category</option>
        </select>
      </FieldLabel>
      {value === "rent" ? <span className="text-xs text-fg-muted">For a deposit you get back, choose Refundable deposits so it isn&apos;t counted as an expense.</span> : null}
      {value === "supplies" ? <span className="text-xs text-fg-muted">For a machine or treatment bed, choose an equipment category so it stays out of operating costs.</span> : null}
      {adding ? (
        <div className="flex flex-col gap-2 rounded-lg border border-line p-3">
          <input aria-label="New category name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void create(); } }} placeholder="Category name" className={fieldControlClass()} />
          {income ? null : <select aria-label="Reports as" value={kind} onChange={(e) => setKind(e.target.value as ExpenseKind)} className={fieldControlClass()}>
            {(["operating", "equipment", "deposit"] as const).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </select>}
          {problem ? <span role="alert" className="text-xs text-danger-fg">{problem}</span> : null}
          <div className="flex gap-2"><Button size="sm" variant="primary" pending={busy} onClick={() => void create()}>Add and choose</Button><Button size="sm" onClick={() => setAdding(false)}>Cancel</Button></div>
        </div>
      ) : null}
      {error ? <span role="alert" className="text-xs text-danger-fg">{error}</span> : null}
    </div>
  );
}

export function formFromExpense(e: PracticeExpense): ExpenseFormInput {
  return {
    incurredOn: e.incurredOn, vendor: e.vendor ?? "", categoryKey: e.categoryKey, total: d2(Math.abs(e.totalCents)), tax: e.taxCents ? d2(Math.abs(e.taxCents)) : "", taxRecoverable: e.taxRecoverable,
    refund: e.totalCents < 0, foreignCurrency: e.originalCurrency ?? "", foreignAmount: e.originalAmountCents ? d2(Math.abs(e.originalAmountCents)) : "",
    businessUsePercent: String(e.businessUsePercent), paymentMethod: e.paymentMethod, notes: e.notes ?? "", description: e.description ?? "",
    lines: (e.lines ?? []).map((l) => ({ categoryKey: l.categoryKey, amount: d2(l.amountCents), tax: l.taxCents ? d2(l.taxCents) : "" })),
    receiptReference: e.receiptReference, receiptId: e.receiptId, receiptSha256: e.receiptSha256,
  };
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
  categories,
  onCategories,
  startWithReceipt,
  initialReceipt,
  taxPolicy,
}: {
  taxPolicy?: TaxPolicy;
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
  categories: CategorySet;
  onCategories: (s: CategorySet) => void;
  startWithReceipt?: boolean;
  initialReceipt?: { id: string; label: string } | null;
}) {
  const [form, setForm] = useState<ExpenseFormInput>(editing ? formFromExpense(editing) : { ...blankForm(todayLocal), ...(initialReceipt ? { receiptId: initialReceipt.id } : {}) });
  const [lineErrors, setLineErrors] = useState<readonly string[]>([]);
  const [errors, setErrors] = useState<Partial<Record<keyof ExpenseFormInput, string>>>({});
  const [readFields, setReadFields] = useState<ReadonlyArray<keyof ExpenseFormInput>>([]);
  const [warnings, setWarnings] = useState<readonly string[]>([]);
  const [receiptPreview, setReceiptPreview] = useState<File | null>(null);
  const [receiptStatus, setReceiptStatus] = useState<string | null>(null);
  const [dupes, setDupes] = useState<ExpenseDuplicateHit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [repeat, setRepeat] = useState<{ on: boolean; frequency: string; endDate: string }>({ on: false, frequency: "m", endDate: "" });
  const requestId = useRef<string>(crypto.randomUUID());
  const scheduleLock = useRef(false);
  const [scheduleNotice, setScheduleNotice] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const [scanApplied, setScanApplied] = useState(false);
  const edited = useRef(new Set<keyof ExpenseFormInput>());

  const set = <K extends keyof ExpenseFormInput>(k: K, v: ExpenseFormInput[K]) => {
    edited.current.add(k);
    setForm((f) => ({ ...f, [k]: v }));
    setReadFields((r) => r.filter((x) => x !== k));
  };

  const receiptLock = useRef(false);
  const [uploading, setUploading] = useState(false);
  const latestForm = useRef(form);
  useLayoutEffect(() => { latestForm.current = form; }, [form]);

  const canScan = process.env.NEXT_PUBLIC_HONE_DOCUMENT_REVIEW === "1" &&
    !editing && !initialReceipt && !form.receiptId && !busy && !uploading && !dupes && !scanApplied &&
    !form.refund && !form.foreignCurrency && !form.lines?.length;

  function applyScan(values: Record<string, string>) {
    if (!canScan || receiptLock.current || scheduleLock.current || latestForm.current !== form) return;
    const scanned = normalizeReceipt({
      vendor: values.vendor,
      date: /^\d{4}-\d{2}-\d{2}$/.test(values.date ?? "") ? values.date : null,
      currency: values.currency,
      total: /^\d{1,9}\.\d{2}$/.test(values.total ?? "") ? values.total : null,
      tax: /^\d{1,9}\.\d{2}$/.test(values.tax ?? "") ? values.tax : null,
    });
    const review = reviewFromReceipt(scanned, currency, form);
    const invalidTax = Boolean(values.tax && !scanned.tax);
    const moneyReady = !invalidTax && scanned.total && scanned.currency === currency.toUpperCase() &&
      !edited.current.has("total") && !edited.current.has("tax");
    const changed = review.readFields.filter(key =>
      !edited.current.has(key) && (key === "vendor" || key === "incurredOn" || moneyReady));
    setForm(current => current === form ? {
      ...current,
      vendor: changed.includes("vendor") ? review.form.vendor : current.vendor,
      incurredOn: changed.includes("incurredOn") ? review.form.incurredOn : current.incurredOn,
      total: changed.includes("total") ? review.form.total : current.total,
      tax: changed.includes("tax") ? review.form.tax : current.tax,
    } : current);
    setReadFields(changed);
    const amountWarning = invalidTax ? "Check the tax and total against the receipt."
      : scanned.total && !scanned.currency ? "Enter the amounts in the studio currency." : null;
    setWarnings(amountWarning ? [...review.warnings, amountWarning] : review.warnings);
    setScanApplied(changed.length > 0);
    setReceiptStatus(changed.length
      ? "Check the highlighted fields. Your edits were kept. The scan didn’t attach the receipt."
      : "No fields changed. Check your entries and the receipt currency.");
  }

  async function onReceipt(file: File) {
    if (busy || receiptLock.current || scheduleLock.current) return;
    receiptLock.current = true;
    setUploading(true);
    setReceiptStatus("Saving the receipt");
    try {
      const r = await api.uploadReceipt(file);
      if (!r.ok) { setReceiptStatus(r.message); return; }
      setReceiptPreview(r.previewFile);
      const attachment = { receiptId: r.receiptId, receiptSha256: r.sha256 };
      // Constraint: Never replace edits made while the receipt was in flight with extracted values.
      if (r.read.status === "read" && latestForm.current === form) {
        const review = reviewFromReceipt(r.read.fields, currency, { ...form, ...attachment });
        setForm((current) => current === form ? review.form : { ...current, ...attachment });
        setReadFields(review.readFields);
        setWarnings(review.warnings);
        setReceiptStatus("Receipt saved. Check each highlighted field against the receipt before saving.");
      } else {
        setForm((current) => ({ ...current, ...attachment }));
        setReadFields([]);
        setReceiptStatus(r.read.status === "failed" ? "Receipt saved, but it couldn't be read. Enter the details below." : "Receipt saved. Enter the details from it below.");
      }
    } catch {
      setReceiptStatus("Could not confirm the upload. Check the receipt inbox before retrying.");
    } finally {
      receiptLock.current = false;
      setUploading(false);
    }
  }

  async function save(skipDuplicateCheck: boolean) {
    if (busy || receiptLock.current || scheduleLock.current) return;
    const v = validateExpense(form, currency, todayLocal, categories, taxPolicy);
    if (!v.ok) { setErrors(v.errors); setLineErrors(v.lineErrors ?? []); return; }
    if (repeat.on && !editing && !recurringDatesValid(v.draft.incurredOn, form.incurredOn, repeat.endDate || null)) {
      setWarnings(["Choose a last date on or after the first expense."]);
      return;
    }
    setErrors({}); setLineErrors([]);
    if (!skipDuplicateCheck) {
      const hits = findExpenseDuplicates({ ...v.draft, ...(editing ? { id: editing.id } : {}) }, existing, { money: (n, c) => money(Math.round(n * 100), c), date: shortDate });
      if (hits.length > 0) { setDupes(hits); return; }
    }
    setDupes(null);
    setBusy(true);
    if (repeat.on && !editing) {
      scheduleLock.current = true;
      try {
        const r = await api.saveRecurring({ clientRequestId: requestId.current, frequency: repeat.frequency, firstDate: form.incurredOn, endDate: repeat.endDate || null, form });
        if (r.ok) onSaved(r.created);
        else if (r.saved) setScheduleNotice(r.message);
        else {
          scheduleLock.current = false;
          setWarnings([r.message]);
        }
      } catch {
        setScheduleNotice("The schedule could not be confirmed. Refresh Books to check it before entering it again.");
      } finally {
        setBusy(false);
      }
      return;
    }
    const r = await api.saveExpense({ ...(editing ? { id: editing.id } : {}), clientRequestId: requestId.current, form });
    setBusy(false);
    if (!r.ok) { if (r.errors) setErrors(r.errors); if (r.lineErrors) setLineErrors(r.lineErrors); if (r.message) setWarnings([r.message]); return; }
    onSaved([r.expense]);
  }

  const setLine = (i: number, l: LineInput) => setForm((f) => ({ ...f, lines: (f.lines ?? []).map((x, j) => (j === i ? l : x)) }));
  const mark = (k: keyof ExpenseFormInput) => (readFields.includes(k) ? READ_MARK : "");
  const err = (k: keyof ExpenseFormInput) => (errors[k] ? <span role="alert" className="text-xs text-danger-fg">{errors[k]}</span> : null);

  if (scheduleNotice) return <p role="status">{scheduleNotice}</p>;

  return (
    <>
    {canScan ? <div className="mb-4"><DocumentReview kind="receipt" onApply={applyScan} /></div> : null}
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => { e.preventDefault(); void save(false); }}
      aria-label={editing ? "Edit expense" : "Add expense"}
    >
      <div
        className="flex flex-col gap-2 rounded-lg border border-dashed border-line-strong p-4"
        onDragOver={(e) => { e.preventDefault(); }}
        onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) void onReceipt(f); }}
      >
        <span className="flex items-center justify-between gap-2 text-sm font-medium">Receipt{!form.receiptId ? <span className="text-xs font-normal text-warning-fg">No receipt yet</span> : null}</span>
        {initialReceipt && form.receiptId === initialReceipt.id && !receiptPreview ? <p className="text-xs text-fg-muted">Using {initialReceipt.label} from your receipt inbox.</p> : null}
        {startWithReceipt && !form.receiptId ? <p className="text-xs text-fg-muted">Take a photo or drop the receipt file here first. You can fill in the details now or save it to the inbox for later.</p> : null}
        {receiptPreview ? <ReceiptPreview file={receiptPreview} className="max-h-56 w-fit rounded-md border border-line object-contain" /> : null}
        <div className="flex flex-wrap gap-2">
          <CameraCaptureButton onFile={onReceipt} />
          <Button disabled={busy || uploading} onClick={() => fileInput.current?.click()}>{form.receiptId ? "Replace receipt" : "Add a photo or PDF"}</Button>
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
        <FieldLabel label="What it was for" className="sm:col-span-2">
          <input value={form.description ?? ""} maxLength={300} onChange={(e) => set("description", e.target.value)} placeholder="For example, F2 probes, box of 50" className={fieldControlClass()} />
        </FieldLabel>
        {(form.lines ?? []).length >= 2 ? (
          <div className="flex flex-col gap-1.5 text-sm"><span className="font-medium">Category</span><span className="text-fg-muted">Split across {(form.lines ?? []).length} categories below.</span></div>
        ) : (
          <CategoryPicker value={form.categoryKey} onChange={(k) => set("categoryKey", k)} categories={categories} onCategories={onCategories} api={api} error={errors.categoryKey} />
        )}
        <FieldLabel label="How you paid">
          <select value={form.paymentMethod} onChange={(e) => set("paymentMethod", e.target.value)} className={fieldControlClass()}>
            {PAYMENT_METHODS.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
          </select>
        </FieldLabel>
        <FieldLabel label={form.foreignCurrency ? `Amount your bank ${form.refund ? "refunded" : "charged"} (${currency})` : `Total ${form.refund ? "refunded" : "paid"} (${currency})`} required>
          <DecimalInput value={form.total} onValueChange={(_n, text) => set("total", text)} placeholder="0.00" className={fieldControlClass({ className: mark("total") })} aria-invalid={!!errors.total} />
          {err("total")}
        </FieldLabel>
        <FieldLabel label={`${taxLabel} on the receipt`} hint="Part of the total. Leave blank if none.">
          <DecimalInput value={form.tax} onValueChange={(_n, text) => set("tax", text)} placeholder="0.00" className={fieldControlClass({ className: mark("tax") })} aria-invalid={!!errors.tax} />
          {err("tax")}
        </FieldLabel>
      </div>

      <details className="rounded-lg border border-line px-4 py-3" open={(form.lines ?? []).length >= 2}>
        <summary className="cursor-pointer text-sm font-medium">Split this receipt across categories</summary>
        <div className="mt-3 flex flex-col gap-2">
          <p className="text-xs text-fg-muted">Use this when one receipt covers different things, like probes and a new lamp. The parts must add up to the total.</p>
          {(form.lines ?? []).map((l, i) => (
            <div key={i} className="grid grid-cols-1 gap-2 rounded-md border border-line p-2 sm:grid-cols-[1.4fr_1fr_1fr_auto]">
              <select aria-label={`Part ${i + 1} category`} value={l.categoryKey} onChange={(e) => setLine(i, { ...l, categoryKey: e.target.value })} className={fieldControlClass()}>
                {pickableCategories(categories).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
              </select>
              <DecimalInput aria-label={`Part ${i + 1} amount`} value={l.amount} onValueChange={(_n, text) => setLine(i, { ...l, amount: text })} placeholder="Amount" className={fieldControlClass()} />
              <DecimalInput aria-label={`Part ${i + 1} ${taxLabel}`} value={l.tax} onValueChange={(_n, text) => setLine(i, { ...l, tax: text })} placeholder={taxLabel} className={fieldControlClass()} />
              <Button size="sm" variant="quiet" aria-label={`Remove part ${i + 1}`} onClick={() => setForm((f) => ({ ...f, lines: (f.lines ?? []).filter((_, j) => j !== i) }))}>Remove</Button>
              {lineErrors[i] ? <span role="alert" className="text-xs text-danger-fg sm:col-span-4">{lineErrors[i]}</span> : null}
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => setForm((f) => ({ ...f, lines: (f.lines ?? []).length === 0 ? [{ categoryKey: f.categoryKey, amount: f.total, tax: f.tax }, { categoryKey: f.categoryKey, amount: "", tax: "" }] : [...(f.lines ?? []), { categoryKey: f.categoryKey, amount: "", tax: "" }] }))}>Add a part</Button>
            {(form.lines ?? []).length > 0 ? <Button size="sm" variant="quiet" onClick={() => setForm((f) => ({ ...f, lines: [] }))}>Don&apos;t split</Button> : null}
          </div>
          {err("lines")}
        </div>
      </details>

      <details className="rounded-lg border border-line px-4 py-3">
        <summary className="cursor-pointer text-sm font-medium">More options</summary>
        <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
          {canRecoverTax(taxPolicy, form.incurredOn) ? (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={form.taxRecoverable} onChange={(e) => set("taxRecoverable", e.target.checked)} className="mt-0.5 h-5 w-5" />
              <span>I may be able to claim this {taxLabel} back<span className="block text-xs text-fg-muted">Your accountant confirms eligibility.</span></span>
            </label>
          ) : (
            <p className="text-sm text-fg-muted">{taxPolicy?.country === "US" ? "Sales tax you pay is counted as part of the cost." : `Your studio's tax settings show no ${taxLabel} registration, so tax paid is counted as part of the cost.`}</p>
          )}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={form.refund === true} onChange={(e) => setForm((f) => ({ ...f, refund: e.target.checked, lines: e.target.checked ? [] : f.lines }))} className="mt-0.5 h-5 w-5" />
            <span>This is a refund or credit<span className="block text-xs text-fg-muted">It lowers spending in its category.</span></span>
          </label>
          <div className="flex flex-col gap-2 sm:col-span-2">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={Boolean(form.foreignCurrency)} onChange={(e) => setForm((f) => ({ ...f, foreignCurrency: e.target.checked ? (currency === "USD" ? "CAD" : "USD") : "", foreignAmount: "" }))} className="h-5 w-5" />
              Bought in another currency
            </label>
            {form.foreignCurrency ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FieldLabel label="Currency on the receipt">
                  <select value={form.foreignCurrency} onChange={(e) => set("foreignCurrency", e.target.value)} className={fieldControlClass()} aria-invalid={!!errors.foreignCurrency}>
                    {KNOWN_CURRENCIES.filter((c) => c !== currency).map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                  {err("foreignCurrency")}
                </FieldLabel>
                <FieldLabel label={`Amount on the receipt (${form.foreignCurrency})`} hint={`Enter the ${currency} amount from your bank as the total. Both are kept.`}>
                  <DecimalInput value={form.foreignAmount ?? ""} onValueChange={(_n, text) => set("foreignAmount", text)} placeholder="0.00" className={fieldControlClass()} aria-invalid={!!errors.foreignAmount} />
                  {err("foreignAmount")}
                </FieldLabel>
              </div>
            ) : null}
          </div>
          <FieldLabel label="Business use (%)" hint="Lower it when part of this was personal.">
            <input inputMode="numeric" value={form.businessUsePercent} onChange={(e) => set("businessUsePercent", e.target.value)} className={fieldControlClass()} aria-invalid={!!errors.businessUsePercent} />
            {err("businessUsePercent")}
          </FieldLabel>
          <FieldLabel label="Notes" className="sm:col-span-2">
            <textarea value={form.notes} onChange={(e) => set("notes", e.target.value)} rows={2} className={fieldControlClass()} />
          </FieldLabel>
          {!editing && (form.lines ?? []).length < 2 ? (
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
                    <input type="date" min={form.incurredOn} value={repeat.endDate} onChange={(e) => setRepeat({ ...repeat, endDate: e.target.value })} className={fieldControlClass()} />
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
            <Button variant="primary" disabled={busy || uploading} onClick={() => void save(true)}>Save anyway</Button>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={uploading} pending={busy} busyLabel="Saving">{editing ? "Save changes" : "Save expense"}</Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
    </>
  );
}
