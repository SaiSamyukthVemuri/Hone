import { describe, expect, it } from "vitest";

import { DEFAULT_EXPENSE_CATEGORIES, archiveCategory, mergeCategory, type CategorySet } from "@/lib/practice-finance/categories";
import { kindsChange, planRules, ruleFor, ruleMatches, ruleProblem, suggestRules, suggestionKey, vendorKey, type CategoryRule, type Filing, type RuleBook } from "@/lib/practice-finance/category-rules";

import { expense } from "./fixtures";

const set = DEFAULT_EXPENSE_CATEGORIES;
let n = 0;
const rule = (vendor: string, categoryKey: string, over: Partial<CategoryRule> = {}): CategoryRule => ({ id: `rule-${++n}`, revision: n, match: "is", vendor, categoryKey, ...over });
const plan = (expenses: ReturnType<typeof expense>[], rules: CategoryRule[], categories: CategorySet = set, filed: Record<string, Filing> = {}) => planRules({ expenses, rules, categories, filed: { ...Object.fromEntries(expenses.map((e) => [e.id, { categoryKey: e.categoryKey, by: "other" as const }])), ...filed } });
const by = (kind: Filing["by"], filed: Record<string, string>): Record<string, Filing> => Object.fromEntries(Object.entries(filed).map(([id, categoryKey]) => [id, { categoryKey, by: kind }]));
const changed = (r: { ok: boolean; set?: CategorySet }) => { if (!r.ok || !r.set) throw new Error("category change refused"); return r.set; };

describe("matching a vendor", () => {
  it("ignores case, accents, spacing and punctuation", () => {
    expect(vendorKey("  Café-Études,  Inc. ")).toBe("cafe etudes inc");
    expect(ruleMatches({ match: "is", vendor: "DECTRO" }, " dectro ")).toBe(true);
    expect(ruleMatches({ match: "is", vendor: "Dectro" }, "Dectro International")).toBe(false);
  });

  it("matches whole words only, so Stripe never catches Pinstripe", () => {
    expect(ruleMatches({ match: "contains", vendor: "stripe" }, "STRIPE *PAYOUT FEE")).toBe(true);
    expect(ruleMatches({ match: "contains", vendor: "stripe" }, "Pinstripe Tailors")).toBe(false);
  });

  it("never matches an expense without a vendor", () => {
    expect(ruleMatches({ match: "contains", vendor: "rent" }, null)).toBe(false);
    expect(ruleMatches({ match: "is", vendor: "!!!" }, "???")).toBe(false);
  });

  it("the exact name wins over words, longer words over shorter, then the newest", () => {
    const broad = rule("Dectro", "supplies", { match: "contains" });
    const longer = rule("Dectro International", "probes", { match: "contains" });
    const exact = rule("Dectro International Inc", "machines");
    expect(ruleFor("Dectro International Inc", [broad, exact, longer])).toBe(exact);
    expect(ruleFor("Dectro International Quebec", [broad, exact, longer])).toBe(longer);
    expect(ruleFor("Dectro Quebec", [broad, exact, longer])).toBe(broad);
    const older = rule("Hydro", "utilities");
    const newer = rule("hydro", "other");
    expect(ruleFor("Hydro", [older, newer])).toBe(newer);
  });
});

describe("a new rule", () => {
  it("is refused when it is empty, too broad, a duplicate or points at a category that isn't in use", () => {
    expect(ruleProblem({ match: "is", vendor: " - ", categoryKey: "rent" }, [], set)).toContain("Enter who you paid");
    expect(ruleProblem({ match: "contains", vendor: "co", categoryKey: "rent" }, [], set)).toContain("at least 3 letters");
    expect(ruleProblem({ match: "is", vendor: "dectro!", categoryKey: "rent" }, [rule("Dectro", "supplies")], set)).toContain("already have a rule");
    expect(ruleProblem({ match: "is", vendor: "Dectro", categoryKey: "retail" }, [], set)).toBe("Choose a current category.");
    expect(ruleProblem({ match: "is", vendor: "Dectro", categoryKey: "rent" }, [], changed(archiveCategory(set, "rent", true)))).toBe("Choose a current category.");
    expect(ruleProblem({ match: "is", vendor: "Dectro", categoryKey: "supplies" }, [], set)).toBeNull();
  });
});

describe("the preview", () => {
  it("lists only expenses whose category would change, newest first, and leaves the rest out", () => {
    const old = expense({ vendor: "Dectro", categoryKey: "other", incurredOn: "2026-01-05" });
    const recent = expense({ vendor: "DECTRO", categoryKey: "admin", incurredOn: "2026-11-05" });
    const same = expense({ vendor: "Dectro", categoryKey: "supplies" });
    const removed = expense({ vendor: "Dectro", categoryKey: "other", voidedAt: "2026-11-11T00:00:00Z" });
    const unrelated = expense({ vendor: "Toronto Hydro", categoryKey: "other" });
    const unnamed = expense({ vendor: null, categoryKey: "other" });
    const split = expense({ vendor: "Dectro", categoryKey: "other", lines: [{ categoryKey: "other", amountCents: 11000, taxCents: 1300 }, { categoryKey: "rent", amountCents: 300, taxCents: 0 }] });
    const p = plan([old, recent, same, removed, unrelated, unnamed, split], [rule("Dectro", "supplies")]);
    expect(p.changes.map((c) => [c.expenseId, c.from, c.to])).toEqual([[recent.id, "admin", "supplies"], [old.id, "other", "supplies"]]);
    expect(p.splitCount).toBe(1);
  });

  it("marks an expense the owner filed by hand, so it starts unselected", () => {
    const e = expense({ vendor: "Dectro", categoryKey: "machines" });
    const held = (filed: Record<string, Filing>) => plan([{ ...e, categoryKey: "decor" }], [rule("Dectro", "supplies")], set, filed).changes[0]!.hold;
    expect(plan([e], [rule("Dectro", "supplies")], set, by("correction", { [e.id]: "machines" })).changes[0]!.hold).toBe("owner");
    expect([held(by("correction", { [e.id]: "decor" })), held(by("pick", { [e.id]: "decor" })), held(by("other", { [e.id]: "decor" }))]).toEqual(["owner", "owner", null]);
  });

  it("leaves an expense unselected when who filed it isn't confirmed for the category it has now", () => {
    const e = expense({ vendor: "Dectro", categoryKey: "decor" });
    expect(plan([e], [rule("Dectro", "supplies")], set, by("other", { [e.id]: "rent" })).changes[0]!.hold).toBe("unsure");
    expect(planRules({ expenses: [e], rules: [rule("Dectro", "supplies")], categories: set }).changes[0]!.hold).toBe("unsure");
  });

  it("holds back equipment and deposits, so a machine never slips into operating costs", () => {
    const machine = expense({ vendor: "Dectro", categoryKey: "machines" });
    const deposit = expense({ vendor: "Dectro", categoryKey: "deposits" });
    const probes = expense({ vendor: "Dectro", categoryKey: "probes" });
    expect(new Map(plan([machine, deposit, probes], [rule("Dectro", "supplies")]).changes.map((c) => [c.from, c.hold]))).toEqual(new Map([["machines", "kind"], ["deposits", "kind"], ["probes", null]]));
    expect(plan([machine], [rule("Dectro", "furniture")]).changes[0]!.hold).toBeNull();
  });

  it("follows a merged category and pauses for an archived one", () => {
    const merged = changed(mergeCategory(set, "admin", "software"));
    const e = expense({ vendor: "Squarespace", categoryKey: "other" });
    const already = expense({ vendor: "Squarespace", categoryKey: "admin" });
    expect(plan([e, already], [rule("Squarespace", "admin")], merged).changes.map((c) => [c.expenseId, c.to])).toEqual([[e.id, "software"]]);
    const archived = changed(archiveCategory(set, "software", true));
    expect(plan([e], [rule("Squarespace", "software"), rule("Squarespace", "platform_fees", { match: "contains" })], archived).changes).toEqual([]);
  });

  it("counts moves that change which part of the books an expense reports in", () => {
    const c = plan([expense({ vendor: "Dectro", categoryKey: "supplies" }), expense({ vendor: "Hydro", categoryKey: "other" })], [rule("Dectro", "machines"), rule("Hydro", "utilities")]).changes;
    expect(kindsChange(c, set)).toBe(1);
  });
});

describe("suggestions", () => {
  const book = (over: Partial<RuleBook> = {}): RuleBook => ({ rules: [], runs: [], dismissed: [], filed: {}, ...over });
  const a = expense({ vendor: "Dectro", categoryKey: "supplies", incurredOn: "2026-10-01" });
  const b = expense({ vendor: "dectro", categoryKey: "supplies", incurredOn: "2026-09-01" });
  const c = expense({ vendor: "Dectro", categoryKey: "supplies" });
  const both = by("correction", { [a.id]: "supplies", [b.id]: "supplies" });
  const suggest = (expenses: ReturnType<typeof expense>[], bk: RuleBook, categories: CategorySet = set) => suggestRules({ expenses, book: bk, categories });

  it("needs two expenses the owner moved to the same category", () => {
    expect(suggest([a, b, c], book())).toEqual([]);
    expect(suggest([a, b, c], book({ filed: by("correction", { [a.id]: "supplies" }) }))).toEqual([]);
    expect(suggest([a, b, c], book({ filed: by("pick", { [a.id]: "supplies", [b.id]: "supplies" }) }))).toEqual([]);
    expect(suggest([a, b, c], book({ filed: both }))).toEqual([{ key: suggestionKey("Dectro", "supplies"), vendor: "Dectro", categoryKey: "supplies", count: 2 }]);
  });

  it("stays quiet when the owner filed the vendor two ways, moved it on since, has a rule, or said not now", () => {
    const machine = expense({ vendor: "Dectro", categoryKey: "machines" });
    expect(suggest([a, b, machine], book({ filed: { ...both, ...by("correction", { [machine.id]: "machines" }) } }))).toEqual([]);
    expect(suggest([a, { ...b, categoryKey: "other" }], book({ filed: both }))).toEqual([]);
    expect(suggest([a, b], book({ filed: both, rules: [rule("dectro", "probes", { match: "contains" })] }))).toEqual([]);
    expect(suggest([a, b], book({ filed: both, dismissed: [suggestionKey("DECTRO", "supplies")] }))).toEqual([]);
    expect(suggest([a, b], book({ filed: both }), changed(archiveCategory(set, "supplies", true)))).toEqual([]);
  });
});
