import { moneyAmountProblem, parseScaled } from "@/lib/vendor/freshbos/money";

import { resolveCategory, type CategorySet } from "./categories";
import type { Period } from "./period";
import { isWholeMonths, monthSegments } from "./period";
import type { PnlColumn } from "./profit-and-loss";

export type BudgetPlan = {
  readonly monthly: ReadonlyArray<{ readonly categoryKey: string; readonly cents: number }>;
  readonly revenueTargetMonthlyCents: number | null;
  readonly currency?: string | null;
};

export const EMPTY_PLAN: BudgetPlan = { monthly: [], revenueTargetMonthlyCents: null };

export type BudgetStatus = "on_track" | "near_limit" | "over";

export const BUDGET_STATUS_TEXT: Record<BudgetStatus, string> = { on_track: "On track", near_limit: "Near limit", over: "Over budget" };

export type BudgetRow = { readonly categoryKey: string; readonly label: string; readonly limitCents: number; readonly spentCents: number; readonly status: BudgetStatus; readonly shareBp: number };

export type BudgetView =
  | { readonly ok: false; readonly reason: "partial_month" | "currency" }
  | { readonly ok: true; readonly months: number; readonly rows: readonly BudgetRow[]; readonly target: { readonly targetCents: number; readonly actualCents: number; readonly shareBp: number; readonly met: boolean } | null };

export const NEAR_LIMIT_BP = 8_000;

export function budgetStatus(spent: number, limit: number): BudgetStatus {
  if (spent > limit) return "over";
  return limit > 0 && spent * 10_000 >= limit * NEAR_LIMIT_BP ? "near_limit" : "on_track";
}

export function monthlyLimits(plan: BudgetPlan, set: CategorySet, months = 1) {
  const limits = new Map<string, number>();
  for (const b of plan.monthly) {
    const k = resolveCategory(b.categoryKey, set).key;
    limits.set(k, (limits.get(k) ?? 0) + b.cents * months);
  }
  return limits;
}

// Constraint: monthly budgets compare with whole months only; merges roll into the target.
export function budgetView(plan: BudgetPlan, column: PnlColumn, period: Period, set: CategorySet, currency?: string): BudgetView {
  if (plan.currency && currency && plan.currency.toUpperCase() !== currency.toUpperCase()) return { ok: false, reason: "currency" };
  if (!isWholeMonths(period)) return { ok: false, reason: "partial_month" };
  const months = monthSegments(period).length;
  const spentBy = new Map<string, number>();
  for (const l of column.operating) spentBy.set(l.key, (spentBy.get(l.key) ?? 0) + l.cents);
  spentBy.set("processing_fees", column.processingFeesCents);
  const limits = monthlyLimits(plan, set, months);
  const rows = [...limits.entries()].map(([k, limit]) => {
    const spent = spentBy.get(k) ?? 0;
    return { categoryKey: k, label: resolveCategory(k, set).label, limitCents: limit, spentCents: spent, status: budgetStatus(spent, limit), shareBp: limit > 0 ? Math.round((spent * 10_000) / limit) : 0 };
  });
  const t = plan.revenueTargetMonthlyCents;
  const target = t && t > 0 ? { targetCents: t * months, actualCents: column.netRevenueCents, shareBp: Math.round((column.netRevenueCents * 10_000) / (t * months)), met: column.netRevenueCents >= t * months } : null;
  return { ok: true, months, rows, target };
}

export function parseBudgetAmount(text: string): number | null | "invalid" {
  const v = text.replace(/[$,\s]/g, "");
  if (v === "") return null;
  if (moneyAmountProblem(v)) return "invalid";
  const s = parseScaled(v, 2);
  if (s === null) return "invalid";
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : "invalid";
}
