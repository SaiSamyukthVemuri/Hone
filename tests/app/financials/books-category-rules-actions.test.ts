import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const STUDIO = "10000000-0000-4000-8000-000000000001";
const OTHER = "10000000-0000-4000-8000-000000000002";
const OWNER = "20000000-0000-4000-8000-000000000001";
const uid = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const h = vi.hoisted(() => ({
  role: "owner",
  tables: {} as Record<string, Row[]>,
  updates: [] as Row[],
  fail: null as null | ((op: string, table: string, payload: Row | null) => boolean),
  reads: 0,
  clock: 0,
}));

function pick(row: Row, column: string): unknown {
  const [name, json] = column.split("->>");
  return json ? ((row[name!] as Row | null)?.[json] ?? null) : row[name!];
}

class Query {
  private filters: Array<(r: Row) => boolean> = [];
  private op: "select" | "insert" | "update" = "select";
  private payload: Row | null = null;
  private columns = "*";
  private sort: { column: string; ascending: boolean } | null = null;
  private window: [number, number] | null = null;
  constructor(private table: string) {}
  select(columns = "*") { this.columns = columns; return this; }
  insert(row: Row) { this.op = "insert"; this.payload = row; return this; }
  update(row: Row) { this.op = "update"; this.payload = row; return this; }
  eq(c: string, v: unknown) { this.filters.push((r) => r[c] === v); return this; }
  in(c: string, v: unknown[]) { this.filters.push((r) => v.includes(r[c])); return this; }
  gte(c: string, v: string) { this.filters.push((r) => String(r[c]) >= v); return this; }
  is(c: string, v: unknown) { this.filters.push((r) => (r[c] ?? null) === v); return this; }
  not(c: string, _op: string, v: unknown) { this.filters.push((r) => (r[c] ?? null) !== v); return this; }
  order(column: string, o?: { ascending?: boolean }) { this.sort ??= { column, ascending: o?.ascending !== false }; return this; }
  range(a: number, b: number) { this.window = [a, b]; return this; }
  limit(n: number) { this.window = [0, n - 1]; return this; }
  then<T>(resolve: (r: { data: Row[] | null; error: { message: string } | null; count: number | null }) => T) { return Promise.resolve(this.run()).then(resolve); }
  private run() {
    if (h.fail?.(this.op, this.table, this.payload)) return { data: null, error: { message: "refused" }, count: null };
    const rows = (h.tables[this.table] ??= []);
    const at = () => new Date(Date.UTC(2026, 11, 22, 12, 0, h.clock++)).toISOString();
    if (this.op === "insert") { rows.push({ id: rows.length + 1, at: at(), ...this.payload }); return { data: null, error: null, count: null }; }
    let hit = rows.filter((r) => this.filters.every((f) => f(r)));
    if (this.op === "update") {
      h.updates.push(this.payload!);
      for (const r of hit) {
        const before = { ...r };
        Object.assign(r, this.payload);
        const events = (h.tables.practice_expense_events ??= []);
        events.push({ id: events.length + 1, studio_id: r.studio_id, expense_id: r.id, action: "updated", actor_user: "user", before_row: before, after_row: { ...r }, at: at() });
      }
    } else h.reads += 1;
    if (this.sort) { const { column, ascending } = this.sort; hit = [...hit].sort((a, b) => (a[column]! < b[column]! ? -1 : a[column]! > b[column]! ? 1 : 0) * (ascending ? 1 : -1)); }
    const count = hit.length;
    if (this.window) hit = hit.slice(this.window[0], this.window[1] + 1);
    const shaped = this.columns.includes(":") ? hit.map((r) => Object.fromEntries(this.columns.split(",").map((c) => c.trim()).map((c) => { const [alias, source] = c.includes(":") ? c.split(":") as [string, string] : [c, c]; return [alias, pick(r, source)]; }))) : hit.map((r) => ({ ...r }));
    return { data: shaped, error: null, count };
  }
}

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: (t: string) => new Query(t) }) }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "20000000-0000-4000-8000-000000000001", role: h.role }, studio: { id: "10000000-0000-4000-8000-000000000001", timezone: "America/Toronto", name: "Synthetic" } }) }));

import { applyExpenseRulesAction, dismissRuleSuggestionAction, loadExpenseRulesAction, removeExpenseRuleAction, saveExpenseRuleAction, undoExpenseRulesAction } from "@/app/(app)/financials/books/rules-actions";
import type { RuleBookResult } from "@/components/practice-finance/api";
import { DEFAULT_CATEGORIES } from "@/lib/practice-finance/categories";
import { planRules, suggestRules, type RuleBook } from "@/lib/practice-finance/category-rules";
import { applyChanges } from "@/lib/practice-finance/category-rules-store";
import { expenseFromRow } from "@/lib/practice-finance/repository";

const spend = (n: number, over: Row = {}): Row => ({
  id: uid(n), studio_id: STUDIO, incurred_on: "2026-11-10", vendor: "Dectro", category_key: "other", total_cents: 11300, tax_cents: 1300, tax_recoverable: true,
  business_use_percent: 100, currency: "CAD", original_currency: null, original_amount_cents: null, payment_method: "card", notes: null, description: null, lines: null,
  import_batch_id: null, receipt_reference: null, receipt_id: null, recurring_template_id: null, voided_at: null, created_at: "2026-11-10T12:00:00Z", practice_expense_receipts: null, ...over,
});
const stored = (n: number) => h.tables.practice_expenses!.find((r) => r.id === uid(n))!;
const audit = () => (h.tables.practice_finance_audit ??= []);
const book = (r: RuleBookResult): RuleBook => { if (!r.ok) throw new Error(r.message); return r.book; };
const dectro = async (categoryKey = "supplies") => book(await saveExpenseRuleAction({ match: "is", vendor: "Dectro", categoryKey })).rules.find((r) => r.vendor === "Dectro")!;
const move = (n: number, from = "other", to = "supplies") => ({ expenseId: uid(n), from, to });
const tick = () => new Date(Date.UTC(2026, 11, 22, 12, 0, h.clock++)).toISOString();
function add(row: Row, at = tick()) {
  h.tables.practice_expenses!.push(row);
  const events = h.tables.practice_expense_events!;
  events.push({ id: events.length + 1, studio_id: row.studio_id, expense_id: row.id, action: "created", actor_user: "user", before_row: null, after_row: { ...row }, at });
}
const loaded = async () => book(await loadExpenseRulesAction());
const holds = (b: RuleBook) => Object.fromEntries(planRules({ ...b, expenses: h.tables.practice_expenses!.map((r) => expenseFromRow(r as never)), categories: DEFAULT_CATEGORIES }).changes.map((c) => [c.expenseId, c.hold]));
const suggestions = (b: RuleBook) => suggestRules({ book: b, expenses: h.tables.practice_expenses!.map((r) => expenseFromRow(r as never)), categories: DEFAULT_CATEGORIES }).map((s) => [s.vendor, s.categoryKey, s.count]);
const byHand = (n: number, to: string) => new Query("practice_expenses").update({ category_key: to }).eq("id", uid(n)).then((r) => r);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T12:00:00Z") });
  h.role = "owner"; h.fail = null; h.updates = []; h.reads = 0; h.clock = 0;
  h.tables = { practice_expenses: [], practice_finance_audit: [], practice_expense_events: [], practice_expense_categories: [] };
  for (const row of [spend(1), spend(2), spend(3, { vendor: "Toronto Hydro" })]) add(row, "2026-11-10T12:00:00Z");
});

afterEach(() => { vi.useRealTimers(); });

describe("who may use category rules", () => {
  it("refuses everyone but the owner before reading or writing anything", async () => {
    h.role = "practitioner";
    const results = await Promise.all([
      loadExpenseRulesAction(), saveExpenseRuleAction({ match: "is", vendor: "Dectro", categoryKey: "supplies" }), removeExpenseRuleAction({ id: uid(9), revision: 1 }),
      dismissRuleSuggestionAction({ vendor: "Dectro", categoryKey: "supplies" }), applyExpenseRulesAction([move(1)]), undoExpenseRulesAction(uid(9)),
    ]);
    expect(results).toEqual(Array.from({ length: 6 }, () => ({ ok: false, message: "Only the studio owner can change the books." })));
    expect([h.reads, audit().length, h.updates.length]).toEqual([0, 0, 0]);
  });

  it("never reads or moves another studio's rules or expenses", async () => {
    audit().push({ id: 1, studio_id: OTHER, entity: "expense", entity_id: uid(50), action: "category_rule_saved", detail: { match: "is", vendor: "Dectro", categoryKey: "rent" }, at: "2026-12-01T00:00:00Z" });
    h.tables.practice_expenses!.push(spend(9, { studio_id: OTHER }));
    expect(book(await loadExpenseRulesAction()).rules).toEqual([]);
    await dectro();
    expect(await applyExpenseRulesAction([move(9)])).toMatchObject({ ok: false });
    expect(stored(9).category_key).toBe("other");
  });
});

describe("rules are kept as history", () => {
  it("saves, edits, removes and puts back a rule without rewriting an entry", async () => {
    const first = await dectro();
    const edited = book(await saveExpenseRuleAction({ id: first.id, revision: first.revision, match: "contains", vendor: "Dectro", categoryKey: "probes" })).rules;
    expect(edited).toEqual([expect.objectContaining({ id: first.id, match: "contains", categoryKey: "probes" })]);
    expect(book(await removeExpenseRuleAction({ id: first.id, revision: edited[0]!.revision })).rules).toEqual([]);
    expect(book(await saveExpenseRuleAction({ id: first.id, match: "contains", vendor: "Dectro", categoryKey: "probes" })).rules).toHaveLength(1);
    expect(audit().map((r) => [r.action, r.entity, r.actor_id])).toEqual([["category_rule_saved", "expense", OWNER], ["category_rule_saved", "expense", OWNER], ["category_rule_removed", "expense", OWNER], ["category_rule_saved", "expense", OWNER]]);
  });

  it("refuses an edit made from an old copy, a duplicate and an unknown category", async () => {
    const first = await dectro();
    await saveExpenseRuleAction({ id: first.id, revision: first.revision, match: "is", vendor: "Dectro", categoryKey: "probes" });
    expect(await saveExpenseRuleAction({ id: first.id, revision: first.revision, match: "is", vendor: "Dectro", categoryKey: "rent" })).toMatchObject({ ok: false, message: expect.stringContaining("another tab") });
    expect(await removeExpenseRuleAction({ id: first.id, revision: first.revision })).toMatchObject({ ok: false });
    expect(await saveExpenseRuleAction({ match: "is", vendor: "DECTRO", categoryKey: "rent" })).toMatchObject({ ok: false, message: expect.stringContaining("already have a rule") });
    expect(await saveExpenseRuleAction({ match: "is", vendor: "Hydro", categoryKey: "nope" })).toMatchObject({ ok: false });
    expect(audit()).toHaveLength(2);
  });

  it("says the rules couldn't be read instead of showing none", async () => {
    h.fail = (op, table) => op === "select" && table === "practice_expense_events";
    expect(await loadExpenseRulesAction()).toEqual({ ok: false, message: "Your category rules couldn't be read. Try again." });
  });
});

describe("moving expenses", () => {
  it("changes nothing until asked, then writes only the category", async () => {
    await dectro();
    expect(h.updates).toEqual([]);
    const before = { ...stored(1) };
    const r = await applyExpenseRulesAction([move(1), move(2)]);
    expect(r).toMatchObject({ ok: true, leftAlone: 0, complete: true });
    expect(h.updates).toEqual([{ category_key: "supplies" }]);
    expect(stored(1)).toEqual({ ...before, category_key: "supplies" });
    expect(stored(3).category_key).toBe("other");
    expect(r.ok && r.updated.map((e) => [e.categoryKey, e.totalCents, e.taxCents])).toEqual([["supplies", 11300, 1300], ["supplies", 11300, 1300]]);
  });

  it("moves only rows a stored rule still explains", async () => {
    await dectro();
    h.tables.practice_expenses!.push(spend(4, { voided_at: "2026-12-01T00:00:00Z" }), spend(5, { lines: [{ categoryKey: "other", amountCents: 11000, taxCents: 1300 }, { categoryKey: "rent", amountCents: 300, taxCents: 0 }] }), spend(6, { category_key: "rent" }));
    const r = await applyExpenseRulesAction([move(1), move(2, "other", "machines"), move(3), move(4), move(5), move(6)]);
    expect(r).toMatchObject({ ok: true, leftAlone: 5 });
    expect([1, 2, 3, 4, 5, 6].map((n) => stored(n).category_key)).toEqual(["supplies", "other", "other", "other", "other", "rent"]);
  });

  it("leaves an expense removed or split while the move was starting", async () => {
    await dectro();
    h.fail = (op, table) => {
      if (op === "insert" && table === "practice_finance_audit") { stored(1).voided_at = "2026-12-22T12:00:00Z"; stored(2).lines = [{ categoryKey: "rent", amountCents: 1, taxCents: 0 }]; }
      return false;
    };
    expect(await applyExpenseRulesAction([move(1), move(2)])).toMatchObject({ ok: true, updated: [], leftAlone: 2 });
    expect([stored(1).category_key, stored(2).category_key]).toEqual(["other", "other"]);
  });

  it("limits the write itself to the studio, whatever ids it is given", async () => {
    h.tables.practice_expenses!.push(spend(9, { studio_id: OTHER }));
    const who = { studio: { id: STUDIO }, practitioner: { id: OWNER } };
    const r = await applyChanges({ from: (t: string) => new Query(t) } as never, who as never, uid(60), [move(1), move(9)]);
    expect(r).toMatchObject({ ok: true, moved: [{ id: uid(1) }] });
    expect(stored(9).category_key).toBe("other");
  });

  it("refuses an empty, repeated, malformed or oversized request", async () => {
    await dectro();
    const many = Array.from({ length: 501 }, (_, i) => move(i + 100));
    for (const bad of [[], [move(1), move(1)], [{ expenseId: "x", from: "a", to: "b" }], many]) expect(await applyExpenseRulesAction(bad)).toMatchObject({ ok: false });
    expect(h.updates).toEqual([]);
  });

  it("moves nothing when the change can't be recorded first", async () => {
    await dectro();
    h.fail = (op, table) => op === "insert" && table === "practice_finance_audit";
    expect(await applyExpenseRulesAction([move(1)])).toEqual({ ok: false, message: "Nothing was changed. Try again." });
    expect(stored(1).category_key).toBe("other");
  });

  it("keeps an interrupted move undoable", async () => {
    await dectro();
    await saveExpenseRuleAction({ match: "is", vendor: "Toronto Hydro", categoryKey: "utilities" });
    h.fail = (op, _t, payload) => op === "update" && payload?.category_key === "utilities";
    const r = await applyExpenseRulesAction([move(1), move(3, "other", "utilities")]);
    expect(r).toMatchObject({ ok: true, complete: false, updated: [{ id: uid(1) }], book: { runs: [{ status: "unfinished" }] } });
    h.fail = null;
    const undone = await undoExpenseRulesAction(r.ok ? r.book!.runs[0]!.id : "");
    expect(undone).toMatchObject({ ok: true, complete: true, updated: [{ id: uid(1) }] });
    expect([stored(1).category_key, stored(3).category_key]).toEqual(["other", "other"]);
  });
});

describe("undo", () => {
  const applied = async (...changes: ReturnType<typeof move>[]) => { const r = await applyExpenseRulesAction(changes); if (!r.ok || !r.book) throw new Error("not applied"); return r.book.runs[0]!.id; };

  it("puts back what the rule moved, once", async () => {
    await dectro();
    const run = await applied(move(1), move(2));
    expect(await undoExpenseRulesAction(run)).toMatchObject({ ok: true, leftAlone: 0, book: { runs: [{ status: "undone" }] } });
    expect([stored(1).category_key, stored(2).category_key]).toEqual(["other", "other"]);
    expect(await undoExpenseRulesAction(run)).toEqual({ ok: false, message: "That change was already undone." });
    expect(await undoExpenseRulesAction(uid(77))).toEqual({ ok: false, message: "That change couldn't be found." });
  });

  it("of a stopped move leaves an expense the move never reached, even when the owner has since filed it the same way", async () => {
    await dectro();
    await saveExpenseRuleAction({ match: "is", vendor: "Toronto Hydro", categoryKey: "utilities" });
    h.fail = (op, _t, payload) => op === "update" && payload?.category_key === "utilities";
    const run = await applied(move(1), move(3, "other", "utilities"));
    h.fail = null;
    await byHand(3, "utilities");
    expect(await undoExpenseRulesAction(run)).toMatchObject({ ok: true, complete: true, leftAlone: 1, updated: [{ id: uid(1) }] });
    expect([stored(1).category_key, stored(3).category_key]).toEqual(["other", "utilities"]);
  });

  it("of a stopped move changes nothing when Hone cannot read what the move reached", async () => {
    await dectro();
    await saveExpenseRuleAction({ match: "is", vendor: "Toronto Hydro", categoryKey: "utilities" });
    h.fail = (op, _t, payload) => op === "update" && payload?.category_key === "utilities";
    const run = await applied(move(1), move(3, "other", "utilities"));
    h.fail = (op, table) => op === "select" && table === "practice_expense_events";
    expect(await undoExpenseRulesAction(run)).toEqual({ ok: false, message: "Nothing was changed. Try again." });
    expect(stored(1).category_key).toBe("supplies");
    h.fail = null;
    expect(await undoExpenseRulesAction(run)).toMatchObject({ ok: true, updated: [{ id: uid(1) }] });
  });

  it("leaves an expense the owner has filed somewhere else since", async () => {
    await dectro();
    const run = await applied(move(1), move(2));
    await byHand(1, "machines");
    expect(await undoExpenseRulesAction(run)).toMatchObject({ ok: true, leftAlone: 1 });
    expect([stored(1).category_key, stored(2).category_key]).toEqual(["machines", "other"]);
  });
});

describe("which expenses wait for the owner to select them", () => {
  const apply = async (...changes: ReturnType<typeof move>[]) => { const r = await applyExpenseRulesAction(changes); if (!r.ok || !r.book) throw new Error("not applied"); return r.book; };
  const undo = async (runId: string) => { const r = await undoExpenseRulesAction(runId); if (!r.ok || !r.book) throw new Error("not undone"); return r.book; };
  const retarget = async (categoryKey: string) => { const [r] = (await loaded()).rules; return book(await saveExpenseRuleAction({ id: r!.id, revision: r!.revision, match: r!.match, vendor: r!.vendor, categoryKey })); };

  it("holds an expense the owner put back by hand after a rule moved it", async () => {
    await dectro();
    await apply(move(1), move(2));
    await byHand(1, "other");
    expect(holds(await loaded())).toEqual({ [uid(1)]: "owner" });
  });

  it("still holds it after the rest of that move is undone", async () => {
    await dectro();
    const run = (await apply(move(1), move(2))).runs[0]!.id;
    await byHand(1, "other");
    expect(holds(await undo(run))).toEqual({ [uid(1)]: "owner", [uid(2)]: null });
  });

  it("offers an expense again after Undo, and holds the one the owner had filed by hand before the move", async () => {
    await dectro();
    await byHand(2, "decor");
    const run = (await apply(move(1), move(2, "decor"))).runs[0]!.id;
    expect(holds(await undo(run))).toEqual({ [uid(1)]: null, [uid(2)]: "owner" });
  });

  it("holds a later hand change that repeats what an old move did", async () => {
    await dectro();
    await undo((await apply(move(1), move(2))).runs[0]!.id);
    await byHand(1, "supplies");
    await apply(move(2));
    expect(holds(await retarget("probes"))).toEqual({ [uid(1)]: "owner", [uid(2)]: null });
  });

  it("holds a new expense the owner filed against the rule in force, and teaches no suggestion from it", async () => {
    const rule = await dectro();
    add(spend(4, { category_key: "education" }));
    add(spend(5, { category_key: "education" }));
    expect(holds(await loaded())).toEqual({ [uid(1)]: null, [uid(2)]: null, [uid(4)]: "owner", [uid(5)]: "owner" });
    expect(suggestions(book(await removeExpenseRuleAction({ id: rule.id, revision: rule.revision })))).toEqual([]);
  });

  it("does not hold a new expense that took the rule's category, repeats, was imported or came before the rule", async () => {
    await dectro();
    add(spend(4, { category_key: "supplies" }));
    add(spend(5, { category_key: "education", recurring_template_id: uid(70) }));
    add(spend(6, { category_key: "education", import_batch_id: uid(71) }));
    expect(holds(await retarget("probes"))).toEqual(Object.fromEntries([1, 2, 4, 5, 6].map((n) => [uid(n), null])));
  });

  it("keeps the hold however many moves and edits come after it", async () => {
    await dectro();
    await byHand(1, "education");
    const events = h.tables.practice_expense_events!;
    const at = tick();
    for (let i = 0; i < 1001; i++) events.push({ id: events.length + 1, studio_id: STUDIO, expense_id: uid(3), action: "updated", actor_user: "user", before_row: { category_key: i % 2 ? "other" : "utilities" }, after_row: { category_key: i % 2 ? "utilities" : "other" }, at });
    for (let i = 0; i < 31; i++) await undo((await apply(move(2))).runs[0]!.id);
    expect(holds(await loaded())).toEqual({ [uid(1)]: "owner", [uid(2)]: null });
    for (let i = 0; i < 20; i++) await undo((await apply(move(2))).runs[0]!.id);
    expect(holds(await loaded())[uid(1)]).not.toBeNull();
  });

  it("reads a move or an undo that stopped part way for what it was", async () => {
    await dectro();
    await saveExpenseRuleAction({ match: "is", vendor: "Toronto Hydro", categoryKey: "utilities" });
    const stopAt = (category: string) => { h.fail = (op, _t, payload) => op === "update" && payload?.category_key === category; };
    await byHand(3, "decor");
    stopAt("utilities");
    const run = (await apply(move(1), move(2), move(3, "decor", "utilities"))).runs[0]!.id;
    h.fail = null;
    await byHand(1, "other");
    expect(holds(await loaded())).toEqual({ [uid(1)]: "owner", [uid(3)]: "owner" });
    await byHand(3, "utilities");
    expect((await loaded()).filed[uid(3)]).toEqual({ categoryKey: "utilities", by: "correction" });
    stopAt("decor");
    expect(holds(await undo(run))).toEqual({ [uid(1)]: "owner", [uid(2)]: null });
    h.fail = null;
    await byHand(2, "supplies");
    await byHand(2, "other");
    expect(holds(await loaded())).toEqual({ [uid(1)]: "owner", [uid(2)]: "owner" });
  });

  it("changes nothing when an undo can't be recorded first", async () => {
    await dectro();
    const run = (await apply(move(1))).runs[0]!.id;
    h.fail = (op, table) => op === "insert" && table === "practice_finance_audit";
    expect(await undoExpenseRulesAction(run)).toEqual({ ok: false, message: "Nothing was changed. Try again." });
    expect(stored(1).category_key).toBe("supplies");
  });

  it("says the rules couldn't be read when an expense's history can't be", async () => {
    await dectro();
    h.fail = (op, table) => op === "select" && table === "practice_expenses";
    expect(await loadExpenseRulesAction()).toEqual({ ok: false, message: "Your category rules couldn't be read. Try again." });
  });

  it("never starts an expense selected when its history is unclear", async () => {
    await dectro();
    h.fail = (op, table, payload) => op === "insert" && table === "practice_finance_audit" && payload?.action !== "category_rules_started";
    const r = await applyExpenseRulesAction([move(1)]);
    h.fail = null;
    expect(r.ok && r.updated).toHaveLength(1);
    await byHand(1, "other");
    await byHand(1, "supplies");
    expect(holds(await retarget("probes"))[uid(1)]).not.toBeNull();
    const plan = planRules({ expenses: [expenseFromRow(spend(8) as never)], rules: (await loaded()).rules, categories: DEFAULT_CATEGORIES });
    expect(plan.changes[0]!.hold).not.toBeNull();
  });
});

describe("what counts as the owner's own correction", () => {
  const corrected = (b: RuleBook) => Object.fromEntries(Object.entries(b.filed).filter(([, f]) => f.by === "correction").map(([id, f]) => [id, f.categoryKey]));

  it("counts a change by hand, and never one made by a rule or by undo", async () => {
    await byHand(3, "utilities");
    await dectro();
    const r = await applyExpenseRulesAction([move(1), move(2)]);
    expect(r.ok && corrected(r.book!)).toEqual({ [uid(3)]: "utilities" });
    const u = await undoExpenseRulesAction(r.ok ? r.book!.runs[0]!.id : "");
    expect(u.ok && corrected(u.book!)).toEqual({ [uid(3)]: "utilities" });
    await byHand(1, "machines");
    expect(corrected(await loaded())).toEqual({ [uid(3)]: "utilities", [uid(1)]: "machines" });
  });

  it("remembers a suggestion the owner turned down", async () => {
    expect(book(await dismissRuleSuggestionAction({ vendor: "Dectro", categoryKey: "supplies" })).dismissed).toEqual(["dectro|supplies"]);
  });
});
