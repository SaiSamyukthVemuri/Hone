"use server";

import { revalidatePath } from "next/cache";

import type { ApplyRulesResult, RuleBookResult } from "@/components/practice-finance/api";
import { MAX_RULE_CHANGES, MAX_RULES, planRules, ruleProblem, suggestionKey, vendorKey, type RuleChange, type RuleInput } from "@/lib/practice-finance/category-rules";
import { applyChanges, dismissSuggestion, readExpensesById, readRuleBook, readRules, readRun, removeRule, saveRule, undoRun } from "@/lib/practice-finance/category-rules-store";
import { readCategories } from "@/lib/practice-finance/repository";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REFUSED = { ok: false as const, message: "Only the studio owner can change the books." };
const UNREAD = { ok: false as const, message: "Your category rules couldn't be read. Try again." };
const UNSAVED = { ok: false as const, message: "The rule couldn't be saved. Try again." };
const STALE = { ok: false as const, message: "This rule changed in another tab. Close and open Category rules to see it." };
const NOT_FOUND = { ok: false as const, message: "That change couldn't be found." };

async function bookResult(supabase: Awaited<ReturnType<typeof createClient>>, studioId: string, saved = true): Promise<RuleBookResult> {
  const book = await readRuleBook(supabase, studioId);
  if (book) return { ok: true, book };
  return saved ? { ok: false, message: "Saved, but your rules couldn't be read back. Close and open Category rules." } : UNREAD;
}

export async function loadExpenseRulesAction(): Promise<RuleBookResult> {
  const who = await getCurrentPractitionerWithStudio();
  if (who.practitioner.role !== "owner") return REFUSED;
  return bookResult(await createClient(), who.studio.id, false);
}

export async function saveExpenseRuleAction(input: RuleInput & { id?: string; revision?: number }): Promise<RuleBookResult> {
  const who = await getCurrentPractitionerWithStudio();
  if (who.practitioner.role !== "owner") return REFUSED;
  if (!input || (input.id !== undefined && !UUID.test(input.id))) return UNSAVED;
  const supabase = await createClient();
  const [read, categories] = await Promise.all([readRules(supabase, who.studio.id), readCategories(supabase, who.studio.id)]);
  if (!read || !categories) return UNREAD;
  const current = read.rules.find((r) => r.id === input.id);
  if (current?.revision !== input.revision) return STALE;
  if (!current && read.rules.length >= MAX_RULES) return { ok: false, message: `You can have up to ${MAX_RULES} rules. Remove one first.` };
  const problem = ruleProblem(input, read.rules.filter((r) => r.id !== input.id), categories);
  if (problem) return { ok: false, message: problem };
  if (!(await saveRule(supabase, who, input.id ?? crypto.randomUUID(), input))) return UNSAVED;
  return bookResult(supabase, who.studio.id);
}

export async function removeExpenseRuleAction(input: { id: string; revision: number }): Promise<RuleBookResult> {
  const who = await getCurrentPractitionerWithStudio();
  if (who.practitioner.role !== "owner") return REFUSED;
  const supabase = await createClient();
  const read = await readRules(supabase, who.studio.id);
  if (!read) return UNREAD;
  const current = read.rules.find((r) => r.id === input?.id);
  if (!current || current.revision !== input.revision) return STALE;
  if (!(await removeRule(supabase, who, current))) return { ok: false, message: "The rule couldn't be removed. Try again." };
  return bookResult(supabase, who.studio.id);
}

export async function dismissRuleSuggestionAction(input: { vendor: string; categoryKey: string }): Promise<RuleBookResult> {
  const who = await getCurrentPractitionerWithStudio();
  if (who.practitioner.role !== "owner") return REFUSED;
  const failed = { ok: false as const, message: "The suggestion couldn't be hidden. Try again." };
  if (typeof input?.vendor !== "string" || input.vendor.length > 200 || !vendorKey(input.vendor) || typeof input.categoryKey !== "string" || !/^[a-z0-9_]{1,64}$/.test(input.categoryKey)) return failed;
  const supabase = await createClient();
  if (!(await dismissSuggestion(supabase, who, suggestionKey(input.vendor, input.categoryKey)))) return failed;
  return bookResult(supabase, who.studio.id);
}

const isChange = (c: RuleChange) => typeof c?.expenseId === "string" && UUID.test(c.expenseId) && typeof c.from === "string" && typeof c.to === "string";

// Security: the preview is only a request, so each row is planned again from the stored rules before it moves.
export async function applyExpenseRulesAction(requested: readonly RuleChange[]): Promise<ApplyRulesResult> {
  const who = await getCurrentPractitionerWithStudio();
  if (who.practitioner.role !== "owner") return REFUSED;
  if (!Array.isArray(requested) || requested.length === 0 || requested.length > MAX_RULE_CHANGES || !requested.every(isChange)) return { ok: false, message: `Choose between 1 and ${MAX_RULE_CHANGES} expenses.` };
  const wanted = new Map(requested.map((c: RuleChange) => [c.expenseId, c] as const));
  if (wanted.size !== requested.length) return { ok: false, message: "An expense was listed twice. Preview again." };
  const supabase = await createClient();
  const [read, categories, expenses] = await Promise.all([readRules(supabase, who.studio.id), readCategories(supabase, who.studio.id), readExpensesById(supabase, who.studio.id, [...wanted.keys()])]);
  if (!read || !categories || !expenses) return { ok: false, message: "Your books couldn't be read, so nothing was changed. Try again." };
  const changes = planRules({ expenses, rules: read.rules, categories }).changes.filter((c) => {
    const w = wanted.get(c.expenseId);
    return w?.from === c.from && w.to === c.to;
  });
  if (changes.length === 0) return { ok: false, message: "These expenses or rules changed since the preview, so nothing was moved. Preview again." };
  const result = await applyChanges(supabase, who, crypto.randomUUID(), changes);
  if (!result.ok) return { ok: false, message: "Nothing was changed. Try again." };
  revalidatePath("/financials/books");
  return { ok: true, updated: result.moved, leftAlone: requested.length - result.moved.length, complete: result.complete, book: await readRuleBook(supabase, who.studio.id) };
}

export async function undoExpenseRulesAction(runId: string): Promise<ApplyRulesResult> {
  const who = await getCurrentPractitionerWithStudio();
  if (who.practitioner.role !== "owner") return REFUSED;
  if (typeof runId !== "string" || !UUID.test(runId)) return NOT_FOUND;
  const supabase = await createClient();
  const run = await readRun(supabase, who.studio.id, runId);
  if (!run) return UNREAD;
  if (run === "missing") return NOT_FOUND;
  if (run.status === "undone") return { ok: false, message: "That change was already undone." };
  const result = await undoRun(supabase, who, run);
  if (!result.ok) return { ok: false, message: "Nothing was changed. Try again." };
  revalidatePath("/financials/books");
  return { ok: true, updated: result.moved, leftAlone: run.changes.length - result.moved.length, complete: result.complete, book: await readRuleBook(supabase, who.studio.id) };
}
