import type { BudgetPlan } from "./budgets";
import type { PracticeExpense } from "./expense";
import type { ExternalIncome } from "./income";
import type { RecurringExpense } from "./recurring";

export type CurrencyMismatch = {
  readonly kind: "expense" | "income" | "recurring" | "budgets";
  readonly id: string;
  readonly date: string | null;
  readonly label: string;
  readonly currency: string;
  readonly cents: number;
};

export type CurrencyCheck =
  | { readonly status: "ok"; readonly currency: string }
  | { readonly status: "missing" }
  | { readonly status: "needs_reconciling"; readonly currency: string; readonly mismatches: readonly CurrencyMismatch[] };

export const CURRENCY_MISSING = "Set the studio's country and currency in payment settings before using Books.";

// Constraint: reports never mix currencies; a record stored in another currency blocks them until reconciled.
export function checkCurrency(input: {
  currency: string | null;
  expenses: readonly PracticeExpense[];
  income: readonly ExternalIncome[];
  recurring?: readonly RecurringExpense[];
  budgets?: BudgetPlan & { readonly currency?: string | null };
}): CurrencyCheck {
  const cur = (input.currency ?? "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(cur)) return { status: "missing" };
  const out: CurrencyMismatch[] = [];
  for (const e of input.expenses) {
    if (e.voidedAt !== null || e.currency.toUpperCase() === cur) continue;
    out.push({ kind: "expense", id: e.id, date: e.incurredOn, label: e.vendor ?? e.description ?? "Expense", currency: e.currency.toUpperCase(), cents: e.totalCents });
  }
  for (const i of input.income) {
    if (i.voidedAt !== null || i.currency.toUpperCase() === cur) continue;
    out.push({ kind: "income", id: i.id, date: i.receivedOn, label: i.description ?? "Income", currency: i.currency.toUpperCase(), cents: i.amountCents });
  }
  for (const r of input.recurring ?? []) {
    if (r.paused || r.template.currency.toUpperCase() === cur) continue;
    out.push({ kind: "recurring", id: r.id, date: r.nextDate, label: r.template.vendor ?? "Repeating expense", currency: r.template.currency.toUpperCase(), cents: r.template.totalCents });
  }
  const b = input.budgets;
  if (b && b.currency && b.currency.toUpperCase() !== cur && (b.monthly.length > 0 || b.revenueTargetMonthlyCents !== null)) {
    out.push({ kind: "budgets", id: "budgets", date: null, label: "Budgets and revenue target", currency: b.currency.toUpperCase(), cents: 0 });
  }
  return out.length ? { status: "needs_reconciling", currency: cur, mismatches: out } : { status: "ok", currency: cur };
}

export function mismatchSummary(c: CurrencyCheck): string | null {
  if (c.status === "missing") return CURRENCY_MISSING;
  if (c.status === "ok") return null;
  const n = c.mismatches.length;
  return `${n} record${n === 1 ? " is" : "s are"} in a currency other than ${c.currency}. Enter the ${c.currency} amount for each before reports can be shown.`;
}
