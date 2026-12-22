import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { localDateString } from "@/lib/booking/tz";
import { chunkIds } from "@/lib/dashboard/in-chunks";
import { fetchAllRows } from "@/lib/export/paginate";
import { shiftYearMonth, yearMonthOf } from "@/lib/finance/statement-period";

import { resolveCategory, type CategorySet } from "./categories";
import { cleanVendor, ruleFinder, type CategoryRule, type Filing, type RuleBook, type RuleChange, type RuleInput, type RuleRun } from "./category-rules";
import type { PracticeExpense } from "./expense";
import { EXPENSE_COLUMNS, expenseFromRow, readCategories, type Who } from "./repository";

// Constraint: rules live as append-only Books history entries, so the newest entry for a rule is its current state.
const SAVED = "category_rule_saved";
const REMOVED = "category_rule_removed";
const DISMISSED = "category_suggestion_dismissed";
const STARTED = "category_rules_started";
const APPLIED = "category_rules_applied";
const STOPPED = "category_rules_stopped";
const UNDO_STARTED = "category_undo_started";
const UNDO_STOPPED = "category_undo_stopped";
const UNDONE = "category_rules_undone";
const RUN_ACTIONS = [STARTED, APPLIED, STOPPED, UNDO_STARTED, UNDO_STOPPED, UNDONE];

const RUN_WINDOW = 200;
const EDIT_WINDOW = 1000;
const MONTHS_BACK = 24;

export type EventRow = { id: number; entity_id: string | null; action: string; detail: unknown; at: string };
export type EditRow = { id: number; expense_id: string; action: string; at: string; actor_user: string | null; from_key: string | null; to_key: string | null; vendor: string | null; recurring: string | null; batch: string | null };
type ExpenseRow = Parameters<typeof expenseFromRow>[0];

type Span = { readonly from: string; readonly to: string | null };
export type StoredRun = { readonly id: string; readonly at: string; readonly changes: readonly RuleChange[]; readonly status: RuleRun["status"]; readonly moving: Span; readonly undoing: readonly Span[] };

const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const words = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

function changesFrom(raw: unknown): RuleChange[] {
  return Array.isArray(raw) ? raw.map(record).flatMap((c) => (typeof c.id === "string" && typeof c.from === "string" && typeof c.to === "string" ? [{ expenseId: c.id, from: c.from, to: c.to }] : [])) : [];
}

export function foldRules(rows: readonly EventRow[]): { rules: CategoryRule[]; dismissed: string[] } {
  const rules = new Map<string, CategoryRule>();
  const dismissed = new Set<string>();
  for (const r of [...rows].sort((a, b) => a.id - b.id)) {
    const d = record(r.detail);
    if (r.action === DISMISSED && typeof d.key === "string") dismissed.add(d.key);
    if (!r.entity_id) continue;
    if (r.action === REMOVED) rules.delete(r.entity_id);
    if (r.action === SAVED && (d.match === "is" || d.match === "contains") && typeof d.vendor === "string" && typeof d.categoryKey === "string") {
      rules.set(r.entity_id, { id: r.entity_id, revision: r.id, match: d.match, vendor: d.vendor, categoryKey: d.categoryKey });
    }
  }
  return { rules: [...rules.values()].sort((a, b) => a.vendor.localeCompare(b.vendor) || a.revision - b.revision), dismissed: [...dismissed] };
}

export function foldRuns(rows: readonly EventRow[]): StoredRun[] {
  const runs = new Map<string, StoredRun>();
  for (const r of [...rows].sort((a, b) => a.id - b.id)) {
    if (!r.entity_id) continue;
    const run = runs.get(r.entity_id);
    if (r.action === STARTED && !run) runs.set(r.entity_id, { id: r.entity_id, at: r.at, changes: changesFrom(record(r.detail).changes), status: "unfinished", moving: { from: r.at, to: null }, undoing: [] });
    if (r.action === STOPPED && run) runs.set(r.entity_id, { ...run, moving: { ...run.moving, to: r.at } });
    if (r.action === APPLIED && run) {
      const left = new Set(words(record(r.detail).skipped));
      runs.set(r.entity_id, { ...run, changes: run.changes.filter((c) => !left.has(c.expenseId)), status: "applied", moving: { ...run.moving, to: r.at } });
    }
    if (r.action === UNDO_STARTED && run) runs.set(r.entity_id, { ...run, undoing: [...run.undoing, { from: r.at, to: null }] });
    if ((r.action === UNDO_STOPPED || r.action === UNDONE) && run) {
      const undoing = run.undoing.map((s, i) => (i === run.undoing.length - 1 ? { ...s, to: r.at } : s));
      runs.set(r.entity_id, { ...run, undoing, status: r.action === UNDONE ? "undone" : run.status });
    }
  }
  return [...runs.values()].reverse();
}

function rulesInForce(rows: readonly EventRow[], categories: CategorySet): (at: string) => ReturnType<typeof ruleFinder> {
  const sorted = [...rows].sort((a, b) => a.id - b.id);
  const finders = new Map<number, ReturnType<typeof ruleFinder>>();
  return (at) => {
    const saved = sorted.filter((r) => Date.parse(r.at) <= Date.parse(at)).length;
    const finder = finders.get(saved) ?? ruleFinder(foldRules(sorted.slice(0, saved)).rules, categories);
    finders.set(saved, finder);
    return finder;
  };
}

const during = (at: string, span: Span) => Date.parse(at) >= Date.parse(span.from) && (span.to === null || Date.parse(at) <= Date.parse(span.to));

// Constraint: a change is automatic only while its move or undo was running, and unsure when that time isn't known.
export function readFilings({ events, runs, runsKnownAfter, ruleRows, categories }: { events: readonly EditRow[]; runs: readonly StoredRun[]; runsKnownAfter: string | null; ruleRows: readonly EventRow[]; categories: CategorySet }): Record<string, Filing> {
  type By = Filing["by"] | "unsure";
  const byExpense = new Map<string, Array<{ run: StoredRun; from: string; to: string }>>();
  for (const run of runs) for (const c of run.changes) byExpense.set(c.expenseId, [...(byExpense.get(c.expenseId) ?? []), { run, from: c.from, to: c.to }]);
  const rulesAt = rulesInForce(ruleRows, categories);
  const now = new Map<string, { categoryKey: string; by: By }>();
  const beforeMove = new Map<string, By>();

  const createdBy = (e: EditRow): By => {
    if (!e.actor_user || e.recurring || e.batch) return "other";
    const rule = rulesAt(e.at)(e.vendor);
    return rule && resolveCategory(e.to_key!, categories).key !== rule.to ? "pick" : "other";
  };
  const automatic = (e: EditRow) => {
    const steps = (byExpense.get(e.expense_id) ?? []).flatMap(({ run, from, to }) => {
      if (from === e.from_key && to === e.to_key) return [{ run, back: false, span: run.moving }];
      if (from === e.to_key && to === e.from_key) return run.undoing.map((span) => ({ run, back: true, span }));
      return [];
    }).filter((s) => during(e.at, s.span));
    return steps.find((s) => s.span.to !== null) ?? steps[0] ?? null;
  };
  const editedBy = (e: EditRow, prior: By): By => {
    if (!e.actor_user) return "other";
    if (runsKnownAfter !== null && Date.parse(e.at) <= Date.parse(runsKnownAfter)) return "unsure";
    const step = automatic(e);
    if (!step) return "correction";
    const key = `${step.run.id}|${e.expense_id}`;
    if (!step.back) beforeMove.set(key, prior);
    if (step.span.to === null) return "unsure";
    return step.back ? beforeMove.get(key) ?? "unsure" : "other";
  };

  for (const e of [...events].sort((a, b) => a.id - b.id)) {
    if (!e.to_key || (e.action === "updated" && (!e.from_key || e.from_key === e.to_key))) continue;
    now.set(e.expense_id, { categoryKey: e.to_key, by: e.action === "created" ? createdBy(e) : editedBy(e, now.get(e.expense_id)?.by ?? "unsure") });
  }
  return Object.fromEntries([...now].flatMap(([id, { categoryKey, by }]) => (by === "unsure" ? [] : [[id, { categoryKey, by }] as const])));
}

const EVENT_COLUMNS = "id, entity_id, action, detail, at";

async function readRuleRows(supabase: SupabaseClient, studioId: string): Promise<EventRow[] | null> {
  const { data, error } = await fetchAllRows<EventRow>((from, to) => supabase.from("practice_finance_audit").select(EVENT_COLUMNS)
    .eq("studio_id", studioId).eq("entity", "expense").in("action", [SAVED, REMOVED, DISMISSED]).order("id").range(from, to), { rowKey: (r) => String(r.id), pageSize: 500, maxPages: 20 });
  return error || !data ? null : data;
}

export async function readRules(supabase: SupabaseClient, studioId: string): Promise<{ rules: CategoryRule[]; dismissed: string[] } | null> {
  const rows = await readRuleRows(supabase, studioId);
  return rows && foldRules(rows);
}

async function readRunRows(supabase: SupabaseClient, studioId: string): Promise<EventRow[] | null> {
  const { data, error } = await supabase.from("practice_finance_audit").select(EVENT_COLUMNS)
    .eq("studio_id", studioId).eq("entity", "expense").in("action", RUN_ACTIONS).order("id", { ascending: false }).limit(RUN_WINDOW);
  return error || !data ? null : (data as EventRow[]);
}

export async function readRun(supabase: SupabaseClient, studioId: string, runId: string): Promise<StoredRun | "missing" | null> {
  const { data, error } = await supabase.from("practice_finance_audit").select(EVENT_COLUMNS)
    .eq("studio_id", studioId).eq("entity", "expense").eq("entity_id", runId).in("action", RUN_ACTIONS).order("id").limit(RUN_WINDOW);
  if (error || !data) return null;
  return foldRuns(data as EventRow[])[0] ?? "missing";
}

function runView(run: StoredRun): RuleRun {
  const counts = new Map<string, number>();
  for (const c of run.changes) counts.set(c.to, (counts.get(c.to) ?? 0) + 1);
  return { id: run.id, at: run.at, status: run.status, moves: [...counts].map(([categoryKey, count]) => ({ categoryKey, count })) };
}

function runsKnownAfter(newestFirst: readonly EventRow[], runs: readonly StoredRun[]): string | null {
  if (newestFirst.length < RUN_WINDOW) return null;
  const known = new Set(runs.map((r) => r.id));
  return (newestFirst.find((r) => !r.entity_id || !known.has(r.entity_id)) ?? newestFirst[newestFirst.length - 1]!).at;
}

const EDIT_COLUMNS = "id, expense_id, action, at, actor_user, from_key:before_row->>category_key, to_key:after_row->>category_key, vendor:after_row->>vendor, recurring:after_row->>recurring_template_id, batch:after_row->>import_batch_id";

type CandidateRow = { id: string; vendor: string | null; category_key: string };

// Constraint: who filed an expense is read from its own history, so activity elsewhere never drops a hold.
async function readCandidateEvents(supabase: SupabaseClient, studioId: string, rules: readonly CategoryRule[], categories: CategorySet): Promise<EditRow[] | null> {
  if (rules.length === 0) return [];
  const since = `${shiftYearMonth(yearMonthOf(localDateString(new Date(), "UTC")), -MONTHS_BACK)}-01`;
  const { data, error } = await fetchAllRows<CandidateRow>((from, to) => supabase.from("practice_expenses").select("id, vendor, category_key")
    .eq("studio_id", studioId).gte("incurred_on", since).is("voided_at", null).is("lines", null).order("id").range(from, to), { rowKey: (r) => r.id });
  if (error || !data) return null;
  const find = ruleFinder(rules, categories);
  const ids = data.filter((r) => { const hit = find(r.vendor); return hit && resolveCategory(r.category_key, categories).key !== hit.to; }).map((r) => r.id);
  const parts = await Promise.all(chunkIds(ids).map((chunk) => fetchAllRows<EditRow>((from, to) => supabase.from("practice_expense_events").select(EDIT_COLUMNS)
    .eq("studio_id", studioId).in("expense_id", chunk).in("action", ["created", "updated"]).order("id").range(from, to) as never, { rowKey: (r) => String(r.id) })));
  return parts.some((p) => p.error || !p.data) ? null : parts.flatMap((p) => p.data!);
}

export async function readRuleBook(supabase: SupabaseClient, studioId: string): Promise<RuleBook | null> {
  const [ruleRows, runRows, categories, recent] = await Promise.all([
    readRuleRows(supabase, studioId),
    readRunRows(supabase, studioId),
    readCategories(supabase, studioId),
    supabase.from("practice_expense_events").select(EDIT_COLUMNS)
      .eq("studio_id", studioId).eq("action", "updated").not("actor_user", "is", null).order("id", { ascending: false }).limit(EDIT_WINDOW),
  ]);
  if (!ruleRows || !runRows || !categories || recent.error || !recent.data) return null;
  const folded = foldRules(ruleRows);
  const runs = foldRuns(runRows);
  const events = await readCandidateEvents(supabase, studioId, folded.rules, categories);
  if (!events) return null;
  const known = { runs, runsKnownAfter: runsKnownAfter(runRows, runs), ruleRows, categories };
  const corrections = Object.entries(readFilings({ ...known, events: recent.data as unknown as EditRow[] })).filter(([, f]) => f.by === "correction");
  return { ...folded, runs: runs.filter((r) => r.changes.length > 0).slice(0, 5).map(runView), filed: { ...Object.fromEntries(corrections), ...readFilings({ ...known, events }) } };
}

async function append(supabase: SupabaseClient, who: Who, entityId: string | null, action: string, detail: Record<string, unknown>): Promise<boolean> {
  const { error } = await supabase.from("practice_finance_audit").insert({ studio_id: who.studio.id, actor_id: who.practitioner.id, entity: "expense", entity_id: entityId, action, detail });
  return !error;
}

export const saveRule = (supabase: SupabaseClient, who: Who, id: string, rule: RuleInput) =>
  append(supabase, who, id, SAVED, { match: rule.match, vendor: cleanVendor(rule.vendor), categoryKey: rule.categoryKey });

export const removeRule = (supabase: SupabaseClient, who: Who, rule: CategoryRule) =>
  append(supabase, who, rule.id, REMOVED, { match: rule.match, vendor: rule.vendor, categoryKey: rule.categoryKey });

export const dismissSuggestion = (supabase: SupabaseClient, who: Who, key: string) => append(supabase, who, null, DISMISSED, { key });

export async function readExpensesById(supabase: SupabaseClient, studioId: string, ids: readonly string[]): Promise<PracticeExpense[] | null> {
  const parts = await Promise.all(chunkIds(ids).map((chunk) => supabase.from("practice_expenses").select(EXPENSE_COLUMNS).eq("studio_id", studioId).in("id", chunk)));
  if (parts.some((p) => p.error || !p.data)) return null;
  return parts.flatMap((p) => (p.data as unknown as ExpenseRow[]).map(expenseFromRow));
}

// Constraint: only category_key is written, and only on a row that still has the category the owner saw.
async function moveCategories(supabase: SupabaseClient, studioId: string, changes: readonly RuleChange[]): Promise<{ moved: PracticeExpense[]; complete: boolean }> {
  const groups = new Map<string, { from: string; to: string; ids: string[] }>();
  for (const c of changes) {
    const key = `${c.from}|${c.to}`;
    const g = groups.get(key) ?? { from: c.from, to: c.to, ids: [] };
    g.ids.push(c.expenseId);
    groups.set(key, g);
  }
  const moved: PracticeExpense[] = [];
  for (const g of groups.values()) {
    for (const chunk of chunkIds(g.ids)) {
      const { data, error } = await supabase.from("practice_expenses").update({ category_key: g.to })
        .eq("studio_id", studioId).eq("category_key", g.from).in("id", chunk).is("voided_at", null).is("lines", null).select(EXPENSE_COLUMNS);
      if (error || !data) return { moved, complete: false };
      moved.push(...(data as unknown as ExpenseRow[]).map(expenseFromRow));
    }
  }
  return { moved, complete: true };
}

// Constraint: the change is recorded before any row moves, so an interrupted run can still be undone.
export async function applyChanges(supabase: SupabaseClient, who: Who, runId: string, changes: readonly RuleChange[]): Promise<{ ok: false } | { ok: true; moved: PracticeExpense[]; complete: boolean }> {
  if (!(await append(supabase, who, runId, STARTED, { changes: changes.map((c) => ({ id: c.expenseId, from: c.from, to: c.to })) }))) return { ok: false };
  const { moved, complete } = await moveCategories(supabase, who.studio.id, changes);
  const done = new Set(moved.map((e) => e.id));
  await (complete
    ? append(supabase, who, runId, APPLIED, { moved: moved.length, skipped: changes.filter((c) => !done.has(c.expenseId)).map((c) => c.expenseId) })
    : append(supabase, who, runId, STOPPED, { moved: moved.length }));
  return { ok: true, moved, complete };
}

// Constraint: a stopped move is known only by its plan, so what it reached is read from each expense's own history.
async function changesThatHappened(supabase: SupabaseClient, studioId: string, run: StoredRun): Promise<readonly RuleChange[] | null> {
  if (run.status !== "unfinished" || run.moving.to === null) return run.changes;
  const parts = await Promise.all(chunkIds(run.changes.map((c) => c.expenseId)).map((chunk) => fetchAllRows<EditRow>((from, to) => supabase.from("practice_expense_events").select(EDIT_COLUMNS)
    .eq("studio_id", studioId).in("expense_id", chunk).eq("action", "updated").order("id").range(from, to) as never, { rowKey: (r) => String(r.id) })));
  if (parts.some((p) => p.error || !p.data)) return null;
  const events = parts.flatMap((p) => p.data!);
  return run.changes.filter((c) => events.some((e) => e.expense_id === c.expenseId && e.from_key === c.from && e.to_key === c.to && during(e.at, run.moving)));
}

export async function undoRun(supabase: SupabaseClient, who: Who, run: StoredRun): Promise<{ ok: false } | { ok: true; moved: PracticeExpense[]; complete: boolean }> {
  const changes = await changesThatHappened(supabase, who.studio.id, run);
  if (!changes || !(await append(supabase, who, run.id, UNDO_STARTED, {}))) return { ok: false };
  const { moved, complete } = await moveCategories(supabase, who.studio.id, changes.map((c) => ({ expenseId: c.expenseId, from: c.to, to: c.from })));
  const recorded = await append(supabase, who, run.id, complete ? UNDONE : UNDO_STOPPED, { restored: moved.length });
  return { ok: true, moved, complete: complete && recorded };
}
