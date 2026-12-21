import { expect, it } from "vitest";

import { archiveCategory, categorySetProblem, createCategory, DEFAULT_CATEGORIES, incomeChoices, isCategoryKey, mergeCategory, moveCategory, renameCategory, resolveCategory, type CategoryChange } from "@/lib/practice-finance/categories";
import { canRecoverTax, registrationAt } from "@/lib/practice-finance/expense";
import { incomeForPeriod, validateIncome } from "@/lib/practice-finance/income";
import { guessCategoryMap } from "@/lib/practice-finance/notion-import";
import { externalIncomeCsv } from "@/lib/practice-finance/accountant-export";

function saved(change: CategoryChange) {
  if (!change.ok) throw new Error(change.message);
  return change.set;
}

const start = "2026-03-01";
const end = "2026-03-31";
const entry = { receivedOn: start, categoryKey: "custom_training", amount: "12.34", tax: "0", refund: true, description: "" };

it("keeps income scoped to the studio and out of expenses, including archived names", () => {
  const set = saved(createCategory(DEFAULT_CATEGORIES, "Training", "income"));
  expect(isCategoryKey(entry.categoryKey, set)).toBe(false);
  expect(validateIncome(entry, "CAD", end, null, DEFAULT_CATEGORIES).ok).toBe(false);
  const hidden = saved(archiveCategory(set, entry.categoryKey, true));
  expect(validateIncome(entry, "CAD", end, null, hidden).ok).toBe(false);
  expect(createCategory(hidden, "  TRAINING ", "income").ok).toBe(false);
  const live = saved(archiveCategory(hidden, entry.categoryKey, false));
  const moved = saved(moveCategory(live, entry.categoryKey, -1));
  expect(incomeChoices(moved).map((c) => c.key)).toEqual(["electrolysis", entry.categoryKey, "retail"]);
  expect(guessCategoryMap(["Training"], moved).Training).toEqual({ kind: "income", key: entry.categoryKey });
});

it("retains the original key and signed refund while reports follow a permanent compatible merge", () => {
  const set = saved(createCategory(DEFAULT_CATEGORIES, "Training", "income"));
  const v = validateIncome(entry, "USD", end, null, set);
  if (!v.ok) throw new Error(JSON.stringify(v.errors));
  const row = { ...v.draft, id: "one", importBatchId: null, voidedAt: null };
  const named = saved(renameCategory(set, "retail", "Sales"));
  const combined = saved(mergeCategory(named, entry.categoryKey, "retail"));
  expect(categorySetProblem(combined, named)).toBeNull();
  expect(incomeForPeriod([row], start, end, "USD", combined).byCategory).toEqual([{ key: "retail", label: "Sales", cents: -1234 }]);
  expect(externalIncomeCsv([row], start, end, "USD", combined)).toContain("Sales");
  expect(row.categoryKey).toBe(entry.categoryKey);
  expect(categorySetProblem(named, combined)).toBeTruthy();
});

it("rejects forged accounting changes and preserves the Statements boundary after a rename", () => {
  const set = saved(renameCategory(DEFAULT_CATEGORIES, "electrolysis", "Clinical services"));
  expect(validateIncome({ ...entry, categoryKey: "electrolysis" }, "CAD", end, start, set).ok).toBe(false);
  for (const [from, to] of [["retail", "electrolysis"], ["travel", "processing_fees"], ["probes", "travel"], ["machines", "deposits"], ["travel", "retail"]] as const) {
    expect(mergeCategory(set, from, to).ok).toBe(false);
    expect(categorySetProblem(set.map((c) => c.key === from ? { ...c, mergedInto: to } : c), set)).toBeTruthy();
  }
  expect(resolveCategory("electrolysis", DEFAULT_CATEGORIES).label).toBe("Electrolysis");
});

it("applies registration changes only from their effective date, without guessing from currency", () => {
  const periods = [{ starts: "2026-05-01", registered: true }, { starts: "2026-01-01", registered: false }];
  expect(registrationAt(periods, "2025-12-31")).toBeNull();
  expect(canRecoverTax({ country: "CA", registered: true, periods }, "2026-04-30")).toBe(false);
  expect(canRecoverTax({ country: "CA", registered: true, periods }, "2026-05-01")).toBe(true);
  expect(canRecoverTax({ country: "US", registered: true, periods }, "2026-05-01")).toBe(false);
});

it("protects the original revision across rename, archive and competing edits", () => {
  const withRevision = DEFAULT_CATEGORIES.map(c => ({ ...c, revision: "v1" }));
  const draft = saved(renameCategory(withRevision, "retail", "Shop"));
  const editedElsewhere = withRevision.map(c => c.key === "retail" ? { ...c, revision: "v2" } : c);
  expect(categorySetProblem(draft, withRevision)).toBeNull();
  expect(categorySetProblem(draft, editedElsewhere)).toMatch(/changed in another tab/);
  expect(categorySetProblem(saved(archiveCategory(draft, "retail", true)), editedElsewhere)).toMatch(/changed in another tab/);
  expect(categorySetProblem(DEFAULT_CATEGORIES, editedElsewhere)).toMatch(/changed in another tab/);
});
