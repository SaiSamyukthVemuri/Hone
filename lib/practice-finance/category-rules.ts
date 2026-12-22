import { isCategoryKey, resolveCategory, type CategorySet } from "./categories";
import { isLive, type PracticeExpense } from "./expense";

export type RuleMatch = "is" | "contains";

export type CategoryRule = {
  readonly id: string;
  readonly revision: number;
  readonly match: RuleMatch;
  readonly vendor: string;
  readonly categoryKey: string;
};

export type RuleInput = { readonly match: RuleMatch; readonly vendor: string; readonly categoryKey: string };

export type RuleRun = {
  readonly id: string;
  readonly at: string;
  readonly status: "applied" | "unfinished" | "undone";
  readonly moves: ReadonlyArray<{ readonly categoryKey: string; readonly count: number }>;
};

export type Filing = { readonly categoryKey: string; readonly by: "correction" | "pick" | "other" };

export type RuleBook = {
  readonly rules: readonly CategoryRule[];
  readonly runs: readonly RuleRun[];
  readonly dismissed: readonly string[];
  readonly filed: Readonly<Record<string, Filing>>;
};

export type RuleChange = { readonly expenseId: string; readonly from: string; readonly to: string };
export type PlannedChange = RuleChange & { readonly expense: PracticeExpense; readonly rule: CategoryRule; readonly hold: "owner" | "kind" | "unsure" | null };
export type RulePlan = { readonly changes: readonly PlannedChange[]; readonly splitCount: number };
export type RuleSuggestion = { readonly key: string; readonly vendor: string; readonly categoryKey: string; readonly count: number };

export const MAX_RULES = 200;
export const MAX_RULE_CHANGES = 500;
export const SUGGEST_AFTER = 2;

const ACCENTS = /[\u{300}-\u{36f}]/gu;

export function vendorKey(text: string | null | undefined): string {
  return (text ?? "").normalize("NFKD").replace(ACCENTS, "").toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim();
}

export function cleanVendor(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 200);
}

export function ruleMatches(rule: Pick<CategoryRule, "match" | "vendor">, vendor: string | null | undefined): boolean {
  const want = vendorKey(rule.vendor);
  const have = vendorKey(vendor);
  if (!want || !have) return false;
  return rule.match === "is" ? have === want : ` ${have} `.includes(` ${want} `);
}

const strength = (a: CategoryRule, b: CategoryRule) =>
  Number(b.match === "is") - Number(a.match === "is") || vendorKey(b.vendor).length - vendorKey(a.vendor).length || b.revision - a.revision;

export function ruleFor(vendor: string | null | undefined, rules: readonly CategoryRule[]): CategoryRule | null {
  return rules.filter((r) => ruleMatches(r, vendor)).sort(strength)[0] ?? null;
}

export function ruleTarget(rule: Pick<CategoryRule, "categoryKey">, set: CategorySet): string | null {
  const key = resolveCategory(rule.categoryKey, set).key;
  return isCategoryKey(key, set) ? key : null;
}

export function ruleFinder(rules: readonly CategoryRule[], set: CategorySet): (vendor: string | null | undefined) => { readonly rule: CategoryRule; readonly to: string } | null {
  const known = new Map<string, { rule: CategoryRule; to: string } | null>();
  return (vendor) => {
    const key = vendorKey(vendor);
    if (!known.has(key)) {
      const rule = ruleFor(vendor, rules);
      const to = rule ? ruleTarget(rule, set) : null;
      known.set(key, rule && to ? { rule, to } : null);
    }
    return known.get(key) ?? null;
  };
}

export function ruleProblem(input: RuleInput, others: readonly CategoryRule[], set: CategorySet): string | null {
  if (input?.match !== "is" && input?.match !== "contains") return "Choose how the name should match.";
  if (typeof input.vendor !== "string" || !vendorKey(input.vendor)) return "Enter who you paid, for example Dectro.";
  if (input.vendor.length > 200) return "Use a name of up to 200 characters.";
  if (input.match === "contains" && vendorKey(input.vendor).length < 3) return "Use at least 3 letters, so the rule doesn't catch other vendors.";
  if (typeof input.categoryKey !== "string" || !isCategoryKey(input.categoryKey, set)) return "Choose a current category.";
  const key = vendorKey(input.vendor);
  if (others.some((r) => r.match === input.match && vendorKey(r.vendor) === key)) return `You already have a rule for ${cleanVendor(input.vendor)}. Edit that one instead.`;
  return null;
}

// Constraint: filed by hand, equipment, a deposit or unconfirmed history: the owner has to select it.
function holdReason(expense: PracticeExpense, to: string, set: CategorySet, filing: Filing | undefined): PlannedChange["hold"] {
  const known = filing?.categoryKey === expense.categoryKey ? filing : undefined;
  if (known && known.by !== "other") return "owner";
  const kind = resolveCategory(expense.categoryKey, set).kind;
  if (kind !== "operating" && kind !== resolveCategory(to, set).kind) return "kind";
  return known ? null : "unsure";
}

// Constraint: a rule only ever proposes a category. Split, removed and unnamed expenses are never proposed.
export function planRules({ expenses, rules, categories, filed = {} }: { expenses: readonly PracticeExpense[]; rules: readonly CategoryRule[]; categories: CategorySet; filed?: RuleBook["filed"] }): RulePlan {
  const changes: PlannedChange[] = [];
  let splitCount = 0;
  const find = ruleFinder(rules, categories);
  for (const expense of expenses) {
    if (!isLive(expense) || !expense.vendor) continue;
    const hit = find(expense.vendor);
    if (!hit) continue;
    if (expense.lines && expense.lines.length >= 2) { splitCount += 1; continue; }
    if (resolveCategory(expense.categoryKey, categories).key === hit.to) continue;
    changes.push({ expense, rule: hit.rule, expenseId: expense.id, from: expense.categoryKey, to: hit.to, hold: holdReason(expense, hit.to, categories, filed[expense.id]) });
  }
  changes.sort((a, b) => b.expense.incurredOn.localeCompare(a.expense.incurredOn) || a.expenseId.localeCompare(b.expenseId));
  return { changes, splitCount };
}

export function kindsChange(changes: readonly RuleChange[], set: CategorySet): number {
  return changes.filter((c) => resolveCategory(c.from, set).kind !== resolveCategory(c.to, set).kind).length;
}

export function suggestionKey(vendor: string, categoryKey: string): string {
  return `${vendorKey(vendor)}|${categoryKey}`;
}

// Constraint: only the owner's own changes teach a suggestion, and a vendor filed two ways teaches nothing.
export function suggestRules({ expenses, book, categories }: { expenses: readonly PracticeExpense[]; book: RuleBook; categories: CategorySet }): RuleSuggestion[] {
  const vendors = new Map<string, { vendor: string; last: string; counts: Map<string, number> }>();
  for (const e of expenses) {
    const filing = book.filed[e.id];
    if (!isLive(e) || !e.vendor || (e.lines && e.lines.length >= 2) || filing?.by !== "correction" || filing.categoryKey !== e.categoryKey) continue;
    const key = vendorKey(e.vendor);
    if (!key) continue;
    const to = resolveCategory(e.categoryKey, categories).key;
    const seen = vendors.get(key) ?? { vendor: e.vendor, last: "", counts: new Map<string, number>() };
    if (e.incurredOn > seen.last) { seen.last = e.incurredOn; seen.vendor = e.vendor; }
    seen.counts.set(to, (seen.counts.get(to) ?? 0) + 1);
    vendors.set(key, seen);
  }
  const out: RuleSuggestion[] = [];
  for (const { vendor, counts } of vendors.values()) {
    if (counts.size !== 1 || ruleFor(vendor, book.rules)) continue;
    const [categoryKey, count] = [...counts][0]!;
    const key = suggestionKey(vendor, categoryKey);
    if (count < SUGGEST_AFTER || !isCategoryKey(categoryKey, categories) || book.dismissed.includes(key)) continue;
    out.push({ key, vendor, categoryKey, count });
  }
  return out.sort((a, b) => b.count - a.count || a.vendor.localeCompare(b.vendor));
}
