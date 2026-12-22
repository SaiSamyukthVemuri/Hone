import type { CategoryRulesApi } from "@/components/practice-finance/api";
import type { CategorySet } from "@/lib/practice-finance/categories";
import { planRules, ruleFinder, ruleProblem, suggestionKey, type CategoryRule, type Filing, type RuleBook, type RuleChange, type RuleRun } from "@/lib/practice-finance/category-rules";
import type { PracticeExpense } from "@/lib/practice-finance/expense";

export type MemoryRules = { api: CategoryRulesApi; current: () => PracticeExpense[]; put: (e: PracticeExpense) => void; ownerMoved: (id: string, to: string) => void };

export function memoryRules(expenses: () => readonly PracticeExpense[], categories: () => CategorySet, log: (s: string) => void): MemoryRules {
  let revision = 0;
  let rules: CategoryRule[] = [];
  let runs: Array<{ view: RuleRun; changes: readonly RuleChange[] }> = [];
  const dismissed: string[] = [];
  const chosen = new Map<string, Filing>();
  const latest = new Map<string, PracticeExpense>();
  const current = () => { const base = expenses().map((e) => latest.get(e.id) ?? e); const ids = new Set(base.map((e) => e.id)); return [...base, ...[...latest.values()].filter((e) => !ids.has(e.id))]; };
  const book = (): RuleBook => ({ rules: [...rules], runs: runs.map((r) => r.view), dismissed: [...dismissed], filed: Object.fromEntries(current().map((e) => { const mine = chosen.get(e.id); return [e.id, mine?.categoryKey === e.categoryKey ? mine : { categoryKey: e.categoryKey, by: "other" as const }]; })) });
  const move = (changes: readonly RuleChange[]) => {
    const byId = new Map(current().map((e) => [e.id, e]));
    return changes.flatMap((c) => {
      const e = byId.get(c.expenseId);
      if (!e || e.voidedAt !== null || e.categoryKey !== c.from) return [];
      const next = { ...e, categoryKey: c.to };
      latest.set(e.id, next);
      return [next];
    });
  };
  return {
    current,
    put: (e) => {
      const target = current().some((x) => x.id === e.id) ? null : ruleFinder(rules, categories())(e.vendor);
      if (target && target.to !== e.categoryKey) chosen.set(e.id, { categoryKey: e.categoryKey, by: "pick" });
      latest.set(e.id, e);
    },
    ownerMoved: (id, to) => { chosen.set(id, { categoryKey: to, by: "correction" }); },
    api: {
      async load() { return { ok: true, book: book() }; },
      async save(input) {
        const problem = ruleProblem(input, rules.filter((r) => r.id !== input.id), categories());
        if (problem) return { ok: false, message: problem };
        const id = input.id ?? crypto.randomUUID();
        rules = [...rules.filter((r) => r.id !== id), { id, revision: ++revision, match: input.match, vendor: input.vendor.trim(), categoryKey: input.categoryKey }].sort((a, b) => a.vendor.localeCompare(b.vendor));
        log("Simulated: rule saved");
        return { ok: true, book: book() };
      },
      async remove({ id }) { rules = rules.filter((r) => r.id !== id); log("Simulated: rule removed"); return { ok: true, book: book() }; },
      async dismiss({ vendor, categoryKey }) { dismissed.push(suggestionKey(vendor, categoryKey)); return { ok: true, book: book() }; },
      async apply(requested) {
        const want = new Map(requested.map((c) => [c.expenseId, c]));
        const changes = planRules({ expenses: current(), rules, categories: categories() }).changes.filter((c) => want.get(c.expenseId)?.to === c.to && want.get(c.expenseId)?.from === c.from);
        const updated = move(changes);
        const counts = new Map<string, number>();
        for (const e of updated) counts.set(e.categoryKey, (counts.get(e.categoryKey) ?? 0) + 1);
        runs = [{ changes, view: { id: crypto.randomUUID(), at: new Date().toISOString(), status: "applied", moves: [...counts].map(([categoryKey, count]) => ({ categoryKey, count })) } }, ...runs];
        log(`Simulated: ${updated.length} expenses moved by rule`);
        return { ok: true, updated, leftAlone: requested.length - updated.length, complete: true, book: book() };
      },
      async undo(runId) {
        const run = runs.find((r) => r.view.id === runId);
        if (!run) return { ok: false, message: "That change couldn't be found." };
        const updated = move(run.changes.map((c) => ({ expenseId: c.expenseId, from: c.to, to: c.from })));
        runs = runs.map((r) => (r === run ? { ...r, view: { ...r.view, status: "undone" } } : r));
        log(`Simulated: ${updated.length} expenses put back`);
        return { ok: true, updated, leftAlone: run.changes.length - updated.length, complete: true, book: book() };
      },
    },
  };
}
