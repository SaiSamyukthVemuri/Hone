import { moneyAmountProblem, parseScaled } from "@/lib/vendor/freshbos/money";

import { INCOME_CATEGORIES } from "./categories";

export type ExternalIncome = {
  readonly id: string;
  readonly receivedOn: string;
  readonly categoryKey: string;
  readonly amountCents: number;
  readonly taxCents: number;
  readonly currency: string;
  readonly description: string | null;
  readonly importBatchId: string | null;
  readonly voidedAt: string | null;
};

export type ExternalIncomeInput = { receivedOn: string; categoryKey: string; amount: string; tax: string; description: string };

export type IncomeValidation =
  | { ok: true; draft: Omit<ExternalIncome, "id" | "voidedAt" | "importBatchId"> }
  | { ok: false; errors: Partial<Record<keyof ExternalIncomeInput, string>> };

const parse = (t: string): number | null => {
  const v = t.replace(/[$,\s]/g, "");
  if (moneyAmountProblem(v)) return null;
  const s = parseScaled(v, 2);
  return s === null ? null : Number(s);
};

// Constraint: Statements own treatment revenue from Hone's start; external can't overlap.
export function honeCoverageProblem(categoryKey: string, date: string, honeRevenueFrom: string | null): string | null {
  if (honeRevenueFrom === null || date < honeRevenueFrom) return null;
  if (categoryKey === "electrolysis") return `Hone Statements already record treatment payments from ${honeRevenueFrom}. Add treatments through Hone so they aren't counted twice.`;
  return null;
}

export function validateIncome(input: ExternalIncomeInput, currency: string, todayLocal: string, honeRevenueFrom: string | null): IncomeValidation {
  const errors: Partial<Record<keyof ExternalIncomeInput, string>> = {};
  const date = input.receivedOn.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) errors.receivedOn = "Enter the date the money came in.";
  else if (date > todayLocal) errors.receivedOn = "The date can't be in the future.";
  if (!INCOME_CATEGORIES.some((c) => c.key === input.categoryKey)) errors.categoryKey = "Choose Electrolysis or Retail.";
  const amount = parse(input.amount);
  if (amount === null || amount <= 0) errors.amount = "Enter the amount received.";
  const tax = input.tax.trim() === "" ? 0 : parse(input.tax);
  if (tax === null || tax < 0 || (amount !== null && tax >= amount)) errors.tax = "Tax must be less than the amount.";
  const overlap = !errors.receivedOn && !errors.categoryKey ? honeCoverageProblem(input.categoryKey, date, honeRevenueFrom) : null;
  if (overlap) errors.categoryKey = overlap;
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, draft: { receivedOn: date, categoryKey: input.categoryKey, amountCents: amount!, taxCents: tax!, currency: currency.toUpperCase(), description: input.description.replace(/\s+/g, " ").trim().slice(0, 300) || null } };
}

export type IncomeTotals = { readonly grossCents: number; readonly taxCents: number; readonly byCategory: ReadonlyArray<{ key: string; label: string; cents: number }> };

export function incomeForPeriod(income: readonly ExternalIncome[], start: string, end: string, currency: string): IncomeTotals {
  const by = new Map<string, number>();
  let gross = 0;
  let tax = 0;
  for (const i of income) {
    if (i.voidedAt !== null || i.receivedOn < start || i.receivedOn > end || i.currency.toUpperCase() !== currency.toUpperCase()) continue;
    gross += i.amountCents;
    tax += i.taxCents;
    by.set(i.categoryKey, (by.get(i.categoryKey) ?? 0) + i.amountCents);
  }
  return { grossCents: gross, taxCents: tax, byCategory: [...by.entries()].map(([key, cents]) => ({ key, label: INCOME_CATEGORIES.find((c) => c.key === key)?.label ?? key, cents })) };
}
