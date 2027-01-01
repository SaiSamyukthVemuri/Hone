import { moneyAmountProblem, parseScaled, percentOfMinor } from "@/lib/vendor/freshbos/money";

import { KNOWN_CURRENCIES } from "./money-text";
import { categoryFor, DEFAULT_EXPENSE_CATEGORIES, isCategoryKey, PAYMENT_METHODS, type CategorySet, type ExpenseKind, type ExpensePaymentMethod } from "./categories";

export type PracticeExpense = {
  readonly id: string;
  readonly studioId: string;
  readonly incurredOn: string;
  readonly vendor: string | null;
  readonly categoryKey: string;
  readonly totalCents: number;
  readonly taxCents: number;
  readonly taxRecoverable: boolean;
  readonly businessUsePercent: number;
  readonly currency: string;
  readonly originalCurrency?: string | null;
  readonly originalAmountCents?: number | null;
  readonly paymentMethod: ExpensePaymentMethod;
  readonly notes: string | null;
  readonly description: string | null;
  readonly lines: readonly ExpenseLine[] | null;
  readonly importBatchId: string | null;
  readonly receiptReference: string | null;
  readonly receiptId: string | null;
  readonly receiptSha256: string | null;
  readonly recurringTemplateId: string | null;
  readonly voidedAt: string | null;
  readonly createdAt: string;
  readonly stripeFeeOverlap?: FeeOverlap | null;
};

// Constraint: the owner's answer for a cost recorded by hand: already in Stripe's records, or a different cost.
export type FeeOverlap = "same" | "separate";

export type ExpenseLine = { readonly categoryKey: string; readonly amountCents: number; readonly taxCents: number };

export type ExpenseDraft = Omit<PracticeExpense, "id" | "studioId" | "voidedAt" | "createdAt" | "recurringTemplateId" | "importBatchId" | "receiptReference" | "description" | "lines" | "stripeFeeOverlap"> & {
  readonly recurringTemplateId?: string | null;
  readonly importBatchId?: string | null;
  readonly receiptReference?: string | null;
  readonly description?: string | null;
  readonly lines?: readonly ExpenseLine[] | null;
};

export type LineInput = { categoryKey: string; amount: string; tax: string };

export type ExpenseFormInput = {
  incurredOn: string;
  vendor: string;
  categoryKey: string;
  total: string;
  tax: string;
  taxRecoverable: boolean;
  businessUsePercent: string;
  paymentMethod: string;
  notes: string;
  description?: string;
  lines?: LineInput[];
  receiptReference?: string | null;
  receiptId?: string | null;
  receiptSha256?: string | null;
  refund?: boolean;
  foreignCurrency?: string;
  foreignAmount?: string;
};

export type RegistrationPeriod = { readonly starts: string; readonly registered: boolean | null };
export type TaxPolicy = { readonly country: "CA" | "US"; readonly registered: boolean | null; readonly periods?: readonly RegistrationPeriod[] };

export function registrationAt(periods: readonly RegistrationPeriod[], date: string): boolean | null {
  return periods.find((version) => version.starts <= date)?.registered ?? null;
}

// Constraint: tax treatment follows the studio's country and registration, never the currency.
export function canRecoverTax(policy: TaxPolicy | undefined, date?: string): boolean {
  if (!policy) return true;
  const registered = date && policy.periods ? registrationAt(policy.periods, date) : policy.registered;
  return policy.country === "CA" && registered !== false;
}

export type ExpenseValidation =
  | { ok: true; draft: ExpenseDraft }
  | { ok: false; errors: Partial<Record<keyof ExpenseFormInput, string>>; lineErrors?: string[] };

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function realDate(s: string): boolean {
  if (!DATE.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d && y >= 2000;
}

function clean(text: string): string {
  return text.replace(/[$,\s]/g, "");
}

function cents(text: string): number | null {
  const scaled = parseScaled(clean(text), 2);
  if (scaled === null) return null;
  const n = Number(scaled);
  return Number.isSafeInteger(n) ? n : null;
}

export function validateExpense(input: ExpenseFormInput, currency: string, todayLocal: string, set: CategorySet = DEFAULT_EXPENSE_CATEGORIES, policy?: TaxPolicy): ExpenseValidation {
  const errors: Partial<Record<keyof ExpenseFormInput, string>> = {};
  let lineErrorList: string[] | undefined;
  const incurredOn = input.incurredOn.trim();
  if (!realDate(incurredOn)) errors.incurredOn = "Enter the date on the receipt.";
  else if (incurredOn > todayLocal) errors.incurredOn = "The date can't be in the future.";

  const totalProblem = moneyAmountProblem(clean(input.total));
  const totalCents = cents(input.total);
  const refund = input.refund === true;
  if (totalProblem || totalCents === null || totalCents <= 0) errors.total = refund ? "Enter the amount refunded to you, for example 42.50." : "Enter the total you paid, for example 42.50.";

  const taxText = input.tax.trim() === "" ? "0" : input.tax;
  const taxCents = cents(taxText);
  if (moneyAmountProblem(clean(taxText)) || taxCents === null || taxCents < 0) errors.tax = "Enter the tax on the receipt, or leave it blank.";
  else if (totalCents !== null && taxCents >= totalCents) errors.tax = "Tax must be less than the total.";

  const studio = currency.toUpperCase();
  const foreign = (input.foreignCurrency ?? "").trim().toUpperCase();
  let originalAmountCents: number | null = null;
  if (foreign !== "") {
    if (!(KNOWN_CURRENCIES as readonly string[]).includes(foreign)) errors.foreignCurrency = "Choose the currency on the receipt.";
    else if (foreign === studio) errors.foreignCurrency = `This is already in ${studio}. Clear the other currency and enter the total.`;
    const o = cents(input.foreignAmount ?? "");
    if (moneyAmountProblem(clean(input.foreignAmount ?? "")) || o === null || o <= 0) errors.foreignAmount = `Enter the amount on the receipt in ${foreign || "its currency"}.`;
    else originalAmountCents = o;
  }

  const rawLines = input.lines ?? [];
  let lines: ExpenseLine[] | null = null;
  if (rawLines.length === 1) errors.lines = "Add another part or choose Don’t split.";
  else if (rawLines.length >= 2 && refund) errors.lines = "A refund goes to one category. Remove the extra parts.";
  else if (rawLines.length >= 2) {
    const lineErrors: string[] = [];
    lines = rawLines.map((l, i) => {
      const a = cents(l.amount);
      const t = l.tax.trim() === "" ? 0 : cents(l.tax);
      if (!isCategoryKey(l.categoryKey, set)) lineErrors[i] = "Choose a category.";
      else if (a === null || a <= 0) lineErrors[i] = "Enter this part's amount.";
      else if (t === null || t < 0 || t >= a) lineErrors[i] = "Tax must be less than this part's amount.";
      return { categoryKey: l.categoryKey, amountCents: a ?? 0, taxCents: t ?? 0 };
    });
    const sumA = lines.reduce((x, l) => x + l.amountCents, 0);
    const sumT = lines.reduce((x, l) => x + l.taxCents, 0);
    if (lineErrors.length) { lineErrorList = lineErrors; errors.lines = "Check the highlighted parts."; }
    else if (totalCents !== null && sumA !== totalCents) errors.lines = `The parts add up to ${(sumA / 100).toFixed(2)}, not the total of ${(totalCents / 100).toFixed(2)}.`;
    else if (taxCents !== null && sumT !== taxCents) errors.lines = `The parts' tax adds up to ${(sumT / 100).toFixed(2)}, not ${(taxCents / 100).toFixed(2)}.`;
  }
  const mainCategory = lines ? lines[0]!.categoryKey : input.categoryKey;
  if (!lines && !isCategoryKey(input.categoryKey, set)) errors.categoryKey = "Choose a category.";

  const pct = Number(input.businessUsePercent.trim() === "" ? "100" : input.businessUsePercent);
  if (!Number.isInteger(pct) || pct < 1 || pct > 100) errors.businessUsePercent = "Enter a whole number from 1 to 100.";

  const method = PAYMENT_METHODS.find((m) => m.key === input.paymentMethod);
  if (!method) errors.paymentMethod = "Choose how you paid.";

  const vendor = input.vendor.replace(/\s+/g, " ").trim().slice(0, 200) || null;
  const notes = input.notes.trim().slice(0, 2000) || null;

  if (Object.keys(errors).length > 0) return { ok: false, errors, ...(lineErrorList ? { lineErrors: lineErrorList } : {}) };
  const sign = refund ? -1 : 1;
  return {
    ok: true,
    draft: {
      incurredOn,
      vendor,
      categoryKey: mainCategory,
      totalCents: sign * (totalCents as number),
      taxCents: sign * (taxCents as number),
      taxRecoverable: (taxCents as number) > 0 && input.taxRecoverable && canRecoverTax(policy, incurredOn),
      businessUsePercent: pct,
      currency: studio,
      originalCurrency: originalAmountCents === null ? null : foreign,
      originalAmountCents: originalAmountCents === null ? null : sign * originalAmountCents,
      paymentMethod: method!.key,
      notes,
      description: (input.description ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || null,
      lines,
      receiptReference: (input.receiptReference ?? "").trim().slice(0, 500) || null,
      receiptId: input.receiptId ?? null,
      receiptSha256: input.receiptSha256 ?? null,
    },
  };
}

export function expenseKind(e: Pick<PracticeExpense, "categoryKey">, set: CategorySet = DEFAULT_EXPENSE_CATEGORIES): ExpenseKind {
  const kind = categoryFor(e.categoryKey, set).kind;
  if (kind === "income") throw new Error("Income cannot be classified as spending.");
  return kind;
}

export function businessShare(amountCents: number, businessUsePercent: number): number {
  if (businessUsePercent >= 100) return amountCents;
  const share = percentOfMinor(Math.abs(amountCents), businessUsePercent);
  return amountCents < 0 ? -share : share;
}

export function expenseCostCents(e: Pick<PracticeExpense, "totalCents" | "taxCents" | "taxRecoverable" | "businessUsePercent">): number {
  const base = e.totalCents - (e.taxRecoverable ? e.taxCents : 0);
  return businessShare(base, e.businessUsePercent);
}

export function recoverableTaxCents(e: Pick<PracticeExpense, "taxCents" | "taxRecoverable" | "businessUsePercent">): number {
  return e.taxRecoverable ? businessShare(e.taxCents, e.businessUsePercent) : 0;
}

export function isLive(e: Pick<PracticeExpense, "voidedAt">): boolean {
  return e.voidedAt === null;
}

export type ExpensePart = { readonly categoryKey: string; readonly kind: ExpenseKind; readonly costCents: number; readonly recoverableTaxCents: number; readonly paidCents: number };

function allocate(total: number, signedWeights: readonly number[]): number[] {
  const weights = signedWeights.map(Math.abs);
  const sum = weights.reduce((a, w) => a + w, 0);
  if (sum <= 0) return weights.map((_, i) => (i === 0 ? total : 0));
  const raw = weights.map((w) => (total * w) / sum);
  const out = raw.map(Math.floor);
  let left = total - out.reduce((a, x) => a + x, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) { if (left <= 0) break; out[i]! += 1; left -= 1; }
  return out;
}

// Constraint: split parts always add back to the whole expense, to the cent.
export function expenseParts(e: Pick<PracticeExpense, "categoryKey" | "totalCents" | "taxCents" | "taxRecoverable" | "businessUsePercent"> & { readonly lines?: readonly ExpenseLine[] | null }, set: CategorySet = DEFAULT_EXPENSE_CATEGORIES): ExpensePart[] {
  const cost = expenseCostCents(e);
  const rec = recoverableTaxCents(e);
  const lines = e.lines && e.lines.length >= 2 ? e.lines : [{ categoryKey: e.categoryKey, amountCents: e.totalCents, taxCents: e.taxCents }];
  const costs = allocate(cost, lines.map((l) => l.amountCents - (e.taxRecoverable ? l.taxCents : 0)));
  const recs = allocate(rec, lines.map((l) => l.taxCents));
  const paid = allocate(businessShare(e.totalCents, e.businessUsePercent), lines.map((l) => l.amountCents));
  return lines.map((l, i) => {
    const cat = categoryFor(l.categoryKey, set);
    if (cat.kind === "income") throw new Error("Income cannot be classified as spending.");
    return { categoryKey: cat.key, kind: cat.kind, costCents: costs[i]!, recoverableTaxCents: recs[i]!, paidCents: paid[i]! };
  });
}

export function hasReceipt(e: Pick<PracticeExpense, "receiptId">): boolean {
  return e.receiptId !== null;
}
