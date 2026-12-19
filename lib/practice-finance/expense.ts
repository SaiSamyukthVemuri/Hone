import { moneyAmountProblem, parseScaled, percentOfMinor } from "@/lib/vendor/freshbos/money";

import { categoryFor, isCategoryKey, PAYMENT_METHODS, type ExpenseKind, type ExpensePaymentMethod } from "./categories";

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
  readonly paymentMethod: ExpensePaymentMethod;
  readonly notes: string | null;
  readonly receiptId: string | null;
  readonly receiptSha256: string | null;
  readonly recurringTemplateId: string | null;
  readonly voidedAt: string | null;
  readonly createdAt: string;
};

export type ExpenseDraft = Omit<PracticeExpense, "id" | "studioId" | "voidedAt" | "createdAt" | "recurringTemplateId"> & {
  readonly recurringTemplateId?: string | null;
};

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
  receiptId?: string | null;
  receiptSha256?: string | null;
};

export type ExpenseValidation =
  | { ok: true; draft: ExpenseDraft }
  | { ok: false; errors: Partial<Record<keyof ExpenseFormInput, string>> };

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function realDate(s: string): boolean {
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

export function validateExpense(input: ExpenseFormInput, currency: string, todayLocal: string): ExpenseValidation {
  const errors: Partial<Record<keyof ExpenseFormInput, string>> = {};
  const incurredOn = input.incurredOn.trim();
  if (!realDate(incurredOn)) errors.incurredOn = "Enter the date on the receipt.";
  else if (incurredOn > todayLocal) errors.incurredOn = "The date can't be in the future.";

  const totalProblem = moneyAmountProblem(clean(input.total));
  const totalCents = cents(input.total);
  if (totalProblem || totalCents === null || totalCents <= 0) errors.total = "Enter the total you paid, for example 42.50.";

  const taxText = input.tax.trim() === "" ? "0" : input.tax;
  const taxCents = cents(taxText);
  if (moneyAmountProblem(clean(taxText)) || taxCents === null || taxCents < 0) errors.tax = "Enter the tax on the receipt, or leave it blank.";
  else if (totalCents !== null && taxCents >= totalCents) errors.tax = "Tax must be less than the total.";

  if (!isCategoryKey(input.categoryKey)) errors.categoryKey = "Choose a category.";

  const pct = Number(input.businessUsePercent.trim() === "" ? "100" : input.businessUsePercent);
  if (!Number.isInteger(pct) || pct < 1 || pct > 100) errors.businessUsePercent = "Enter a whole number from 1 to 100.";

  const method = PAYMENT_METHODS.find((m) => m.key === input.paymentMethod);
  if (!method) errors.paymentMethod = "Choose how you paid.";

  const vendor = input.vendor.replace(/\s+/g, " ").trim().slice(0, 200) || null;
  const notes = input.notes.trim().slice(0, 2000) || null;

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    draft: {
      incurredOn,
      vendor,
      categoryKey: input.categoryKey,
      totalCents: totalCents as number,
      taxCents: taxCents as number,
      taxRecoverable: (taxCents as number) > 0 && input.taxRecoverable,
      businessUsePercent: pct,
      currency: currency.toUpperCase(),
      paymentMethod: method!.key,
      notes,
      receiptId: input.receiptId ?? null,
      receiptSha256: input.receiptSha256 ?? null,
    },
  };
}

export function expenseKind(e: Pick<PracticeExpense, "categoryKey">): ExpenseKind {
  return categoryFor(e.categoryKey).kind;
}

export function businessShare(amountCents: number, businessUsePercent: number): number {
  if (businessUsePercent >= 100) return amountCents;
  return percentOfMinor(amountCents, businessUsePercent);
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
