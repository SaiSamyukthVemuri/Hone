"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import { ContentSwap } from "@/components/motion/content-swap";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState, SuccessState } from "@/components/ui/feedback-state";
import { fieldControlClass, FieldLabel } from "@/components/ui/field";
import { Panel } from "@/components/ui/panel";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/ui/status-pill";
import { categoryFor, pickableCategories, type CategorySet } from "@/lib/practice-finance/categories";
import { planRules, ruleFor, ruleProblem, ruleTarget, suggestRules, vendorKey, type CategoryRule, type RuleBook, type RuleChange, type RuleInput, type RuleRun, type RuleSuggestion } from "@/lib/practice-finance/category-rules";
import type { PracticeExpense } from "@/lib/practice-finance/expense";
import { shortDate } from "@/lib/practice-finance/format";

import type { ApplyRulesResult, CategoryRulesApi, RuleBookResult } from "./api";
import { CategoryRulesPreview } from "./category-rules-preview";
import { Sheet } from "./sheet";

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const DRAFT = "draft";
type Loaded = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; book: RuleBook };
type View = { kind: "list" } | { kind: "preview"; ruleId: string | null };
type Feedback = { tone: "done" | "problem"; title: string; description?: string; action?: { label: string; run: () => void } };
type SavedRule = RuleInput & { id?: string; revision?: number };

function localDay(iso: string): string {
  const d = new Date(iso);
  return shortDate(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
}

const ruleName = (r: Pick<CategoryRule, "match" | "vendor">) => (r.match === "is" ? r.vendor : `Names with "${r.vendor}"`);

export function CategoryRules({ api, expenses, categories, currency, onExpenses }: { api: CategoryRulesApi; expenses: readonly PracticeExpense[]; categories: CategorySet; currency: string; onExpenses: (changed: PracticeExpense[]) => void }) {
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const [open, setOpen] = useState(false);
  const turn = useRef(0);

  const read = useCallback(async () => {
    const mine = ++turn.current;
    let r: RuleBookResult;
    try { r = await api.load(); } catch { r = { ok: false, message: "Check your connection and try again." }; }
    if (mine === turn.current) setLoaded(r.ok ? { status: "ready", book: r.book } : { status: "error", message: r.message });
  }, [api]);
  useEffect(() => { void read(); return () => { turn.current += 1; }; }, [read]);

  const setBook = useCallback((book: RuleBook) => { turn.current += 1; setLoaded({ status: "ready", book }); }, []);
  const book = loaded.status === "ready" ? loaded.book : null;
  const waiting = useMemo(() => (book ? planRules({ expenses, rules: book.rules, categories, filed: book.filed }).changes.filter((c) => !c.hold).length : 0), [book, expenses, categories]);
  const suggestions = useMemo(() => (book ? suggestRules({ expenses, book, categories }) : []), [book, expenses, categories]);
  const close = useCallback(() => setOpen(false), []);

  let status = "Checking your rules";
  if (loaded.status === "error") status = "Your rules couldn't be read.";
  if (book) {
    const parts = [waiting ? `${plural(waiting, "expense")} can move to the category you chose` : "", suggestions.length ? plural(suggestions.length, "suggestion") : ""].filter(Boolean);
    status = parts.length ? `${parts.join(", ")}.` : book.rules.length ? `${plural(book.rules.length, "rule")}, nothing to update.` : "File each vendor under the same category every time.";
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line bg-surface px-4 py-3">
        <div className="min-w-0 flex-[1_1_14rem]">
          <h2 className="text-sm font-semibold">Category rules</h2>
          <p role="status" className="text-sm text-fg-muted">{status}</p>
        </div>
        <Button size="sm" onClick={() => { setOpen(true); void read(); }}>{book && !book.rules.length && !suggestions.length ? "Add a rule" : "Open rules"}</Button>
      </div>
      <Sheet open={open} title="Category rules" onClose={close} wide>
        {loaded.status === "loading" ? (
          <div role="status" aria-label="Loading your rules" className="flex flex-col gap-4"><Skeleton className="h-48 w-full" /><Skeleton className="h-28 w-full" /></div>
        ) : loaded.status === "error" ? (
          <ErrorState title="Your rules couldn't be read." description={loaded.message} retry={{ onRetry: () => { setLoaded({ status: "loading" }); void read(); } }} />
        ) : (
          <RulesBody api={api} book={loaded.book} suggestions={suggestions} expenses={expenses} categories={categories} currency={currency} onBook={setBook} onReload={read} onExpenses={onExpenses} />
        )}
      </Sheet>
    </>
  );
}

function RulesBody({ api, book, suggestions, expenses, categories, currency, onBook, onReload, onExpenses }: {
  api: CategoryRulesApi; book: RuleBook; suggestions: readonly RuleSuggestion[]; expenses: readonly PracticeExpense[]; categories: CategorySet; currency: string;
  onBook: (b: RuleBook) => void; onReload: () => Promise<void>; onExpenses: (changed: PracticeExpense[]) => void;
}) {
  const [view, setView] = useState<View>({ kind: "list" });
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [formTurn, setFormTurn] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  const lock = useRef(false);
  const label = (key: string) => categoryFor(key, categories).label;
  const plan = useMemo(() => planRules({ expenses, rules: book.rules, categories, filed: book.filed }), [expenses, book, categories]);
  const perRule = useMemo(() => { const m = new Map<string, number>(); for (const c of plan.changes) m.set(c.rule.id, (m.get(c.rule.id) ?? 0) + 1); return m; }, [plan]);

  const say = (f: Feedback) => setFeedback(f);
  const show = (v: View) => setView(v);
  const settled = useRef(false);
  useEffect(() => {
    if (!settled.current) { settled.current = true; return; }
    top.current?.focus({ preventScroll: true });
    if (top.current?.parentElement) top.current.parentElement.scrollTop = 0;
  }, [feedback, view]);

  async function run<T>(key: string, work: () => Promise<T>, lost: Feedback): Promise<T | null> {
    if (lock.current) return null;
    lock.current = true;
    setBusy(key);
    setFeedback(null);
    try { return await work(); } catch { say(lost); void onReload(); return null; } finally { lock.current = false; setBusy(null); }
  }
  const unsure: Feedback = { tone: "problem", title: "We couldn't confirm that.", description: "Check your rules below before trying again." };
  const unsureMove: Feedback = { tone: "problem", title: "We couldn't confirm the change.", description: "Refresh Books to see which expenses moved. Any that did can be undone under Recent changes." };

  async function save(key: string, input: SavedRule): Promise<string | null> {
    const r = await run(key, () => api.save(input), unsure);
    if (!r) return null;
    if (!r.ok) return r.message;
    onBook(r.book);
    setEditing(null);
    setFormTurn((n) => n + 1);
    const saved = r.book.rules.find((x) => x.match === input.match && vendorKey(x.vendor) === vendorKey(input.vendor));
    const moves = saved ? planRules({ expenses, rules: r.book.rules, categories, filed: r.book.filed }).changes.filter((c) => c.rule.id === saved.id).length : 0;
    say({ tone: "done", title: "Rule saved.", description: moves ? "Nothing has moved yet. Check the expenses below first." : "No expenses to move now. New expenses for this vendor start in this category." });
    if (saved && moves) setView({ kind: "preview", ruleId: saved.id });
    return null;
  }

  async function remove(rule: CategoryRule) {
    const r = await run(`remove-${rule.id}`, () => api.remove({ id: rule.id, revision: rule.revision }), unsure);
    if (!r) return;
    if (!r.ok) { say({ tone: "problem", title: r.message }); return; }
    onBook(r.book);
    const back = { id: rule.id, match: rule.match, vendor: rule.vendor, categoryKey: rule.categoryKey };
    say({ tone: "done", title: "Rule removed.", description: "Expenses keep the category they have.", action: { label: "Put it back", run: () => { void restore(back); } } });
  }

  async function restore(rule: SavedRule) {
    const r = await run("restore", () => api.save(rule), unsure);
    if (!r) return;
    if (!r.ok) { say({ tone: "problem", title: r.message }); return; }
    onBook(r.book);
    say({ tone: "done", title: "Rule put back." });
  }

  async function dismiss(s: RuleSuggestion) {
    const r = await run(`dismiss-${s.key}`, () => api.dismiss({ vendor: s.vendor, categoryKey: s.categoryKey }), unsure);
    if (!r) return;
    if (r.ok) onBook(r.book); else say({ tone: "problem", title: r.message });
  }

  function finish(r: Extract<ApplyRulesResult, { ok: true }>) {
    if (r.updated.length) onExpenses(r.updated);
    if (r.book) onBook(r.book); else void onReload();
  }

  async function apply(changes: readonly RuleChange[]) {
    const r = await run("apply", () => api.apply(changes), unsureMove);
    if (!r) return;
    if (!r.ok) { say({ tone: "problem", title: r.message }); return; }
    finish(r);
    setView({ kind: "list" });
    const last = r.book?.runs[0];
    const action = last && last.status !== "undone" && r.updated.length ? { label: "Undo", run: () => { void undo(last.id); } } : undefined;
    if (!r.complete) { say({ tone: "problem", title: `Stopped after ${plural(r.updated.length, "expense")}.`, description: "Preview again to move the rest, or undo what moved.", action }); return; }
    say({ tone: "done", title: `Moved ${plural(r.updated.length, "expense")}.`, description: r.leftAlone ? `${plural(r.leftAlone, "expense")} changed since the preview and stayed as ${r.leftAlone === 1 ? "it was" : "they were"}.` : "Amounts are unchanged.", action });
  }

  async function undo(runId: string) {
    const r = await run(`undo-${runId}`, () => api.undo(runId), unsureMove);
    if (!r) return;
    if (!r.ok) { say({ tone: "problem", title: r.message }); return; }
    finish(r);
    if (!r.complete) { say({ tone: "problem", title: "The undo didn't finish.", description: `${plural(r.updated.length, "expense")} went back. Choose Undo again to finish.` }); return; }
    say({ tone: "done", title: `Put ${plural(r.updated.length, "expense")} back.`, description: r.leftAlone ? r.leftAlone === 1 ? "1 expense was left as it is. It was already in its old category, or was changed since." : `${r.leftAlone} expenses were left as they are. They were already in their old category, or were changed since.` : undefined });
  }

  const shown = view.kind === "preview" ? plan.changes.filter((c) => view.ruleId === null || c.rule.id === view.ruleId) : [];
  const banner: ReactNode = feedback ? (
    feedback.tone === "done"
      ? <SuccessState title={feedback.title} description={feedback.description} action={feedback.action ? <Button size="sm" pending={busy !== null} onClick={feedback.action.run}>{feedback.action.label}</Button> : undefined} />
      : <div className="flex flex-col gap-2"><ErrorState title={feedback.title} description={feedback.description} />{feedback.action ? <span><Button size="sm" pending={busy !== null} onClick={feedback.action.run}>{feedback.action.label}</Button></span> : null}</div>
  ) : null;

  return (
    <div ref={top} tabIndex={-1} className="relative flex flex-col gap-4 outline-hidden">
      {banner}
      <ContentSwap swapKey={view.kind}>
        {view.kind === "preview" ? (
          <CategoryRulesPreview key={view.ruleId ?? "all"} changes={shown} splitCount={view.ruleId === null ? plan.splitCount : 0} categories={categories} currency={currency} pending={busy === "apply"} onBack={() => { setFeedback(null); show({ kind: "list" }); }} onApply={(c) => void apply(c)} />
        ) : (
          <div className="flex flex-col gap-4">
            {suggestions.length ? (
              <Panel title="Suggested from your own changes" headingLevel={3}>
                <ul className="flex flex-col divide-y divide-line">
                  {suggestions.map((s) => (
                    <li key={s.key} className="flex flex-wrap items-center gap-2 py-2 first:pt-0 last:pb-0">
                      <span className="min-w-0 flex-[1_1_16rem] text-sm">You filed {s.count} <b className="font-medium">{s.vendor}</b> expenses under <b className="font-medium">{label(s.categoryKey)}</b>.</span>
                      <span className="flex gap-1">
                        <Button size="sm" variant="primary" pending={busy === `suggest-${s.key}`} aria-label={`Make a rule for ${s.vendor}`} onClick={async () => { const problem = await save(`suggest-${s.key}`, { match: "is", vendor: s.vendor, categoryKey: s.categoryKey }); if (problem) say({ tone: "problem", title: problem }); }}>Make it a rule</Button>
                        <Button size="sm" variant="quiet" pending={busy === `dismiss-${s.key}`} aria-label={`Not now, ${s.vendor}`} onClick={() => void dismiss(s)}>Not now</Button>
                      </span>
                    </li>
                  ))}
                </ul>
              </Panel>
            ) : null}
            <Panel title="New rule" headingLevel={3}>
              <RuleForm key={formTurn} book={book} expenses={expenses} categories={categories} pending={busy === "new"} onSave={(input) => save("new", input)} />
            </Panel>
            <Panel title="Your rules" headingLevel={3} aside={plan.changes.length && perRule.size > 1 ? <Button size="sm" onClick={() => { setFeedback(null); show({ kind: "preview", ruleId: null }); }}>Preview all {plan.changes.length}</Button> : undefined}>
              {book.rules.length === 0 ? <EmptyState inset title="No rules yet." description="Add one above. If you move two expenses from one vendor to the same category, Hone suggests a rule." /> : (
                <ul className="flex flex-col divide-y divide-line">
                  {book.rules.map((r) => editing === r.id ? (
                    <li key={r.id} className="py-3 first:pt-0 last:pb-0">
                      <RuleForm rule={r} book={book} expenses={expenses} categories={categories} pending={busy === `edit-${r.id}`} onCancel={() => setEditing(null)} onSave={(input) => save(`edit-${r.id}`, { ...input, id: r.id, revision: r.revision })} />
                    </li>
                  ) : (
                    <li key={r.id} className="flex flex-wrap items-center gap-2 py-2 first:pt-0 last:pb-0">
                      <span className="flex min-w-0 flex-[1_1_14rem] flex-col gap-0.5 text-sm">
                        <b className="break-words font-medium">{ruleName(r)}</b>
                        <span className="flex flex-wrap items-center gap-2 text-fg-muted">{label(r.categoryKey)}{ruleTarget(r, categories) === null ? <><StatusPill tone="warning">Paused</StatusPill><span className="text-xs">This category is archived. Edit the rule to choose another.</span></> : null}</span>
                      </span>
                      <span className="flex flex-wrap gap-1">
                        {perRule.has(r.id) ? <Button size="sm" aria-label={`Preview ${plural(perRule.get(r.id)!, "expense")} for ${r.vendor}`} onClick={() => { setFeedback(null); show({ kind: "preview", ruleId: r.id }); }}>Preview {perRule.get(r.id)}</Button> : null}
                        <Button size="sm" variant="quiet" aria-label={`Edit rule for ${r.vendor}`} onClick={() => setEditing(r.id)}>Edit</Button>
                        <Button size="sm" variant="quiet" pending={busy === `remove-${r.id}`} aria-label={`Remove rule for ${r.vendor}`} onClick={() => void remove(r)}>Remove</Button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
            {book.runs.length ? (
              <Panel title="Recent changes" headingLevel={3}>
                <ul className="flex flex-col divide-y divide-line">{book.runs.map((r) => <RunRow key={r.id} run={r} label={label} pending={busy === `undo-${r.id}`} onUndo={() => void undo(r.id)} />)}</ul>
              </Panel>
            ) : null}
          </div>
        )}
      </ContentSwap>
    </div>
  );
}

function RunRow({ run, label, pending, onUndo }: { run: RuleRun; label: (key: string) => string; pending: boolean; onUndo: () => void }) {
  const what = run.moves.map((m) => `${m.count} to ${label(m.categoryKey)}`).join(", ");
  return (
    <li className="flex flex-wrap items-center gap-2 py-2 first:pt-0 last:pb-0">
      <span className="flex min-w-0 flex-[1_1_14rem] flex-col gap-0.5 text-sm">
        <span>{what}</span>
        <span className="text-xs text-fg-muted">{localDay(run.at)}{run.status === "unfinished" ? ". This change stopped part way. Undo puts back whatever moved." : ""}</span>
      </span>
      {run.status === "undone" ? <StatusPill>Undone</StatusPill> : <Button size="sm" pending={pending} aria-label={`Undo ${what}`} onClick={onUndo}>Undo</Button>}
    </li>
  );
}

function RuleForm({ rule, book, expenses, categories, pending, onSave, onCancel }: { rule?: CategoryRule; book: RuleBook; expenses: readonly PracticeExpense[]; categories: CategorySet; pending: boolean; onSave: (input: RuleInput) => Promise<string | null>; onCancel?: () => void }) {
  const [input, setInput] = useState<RuleInput>({ match: rule?.match ?? "is", vendor: rule?.vendor ?? "", categoryKey: rule ? ruleTarget(rule, categories) ?? "" : "" });
  const [problem, setProblem] = useState<string | null>(null);
  const listId = useId();
  const others = useMemo(() => book.rules.filter((r) => r.id !== rule?.id), [book.rules, rule]);
  const vendors = useMemo(() => {
    const names = new Map<string, string>();
    for (const e of expenses) if (e.vendor && e.voidedAt === null) names.set(vendorKey(e.vendor), e.vendor);
    return [...names.values()].sort((a, b) => a.localeCompare(b));
  }, [expenses]);
  const reach = useMemo(() => {
    if (ruleProblem(input, others, categories)) return null;
    const draft: CategoryRule = { ...input, id: DRAFT, revision: Number.MAX_SAFE_INTEGER };
    const names = vendors.filter((v) => ruleFor(v, [...others, draft])?.id === DRAFT);
    const moves = planRules({ expenses, rules: [...others, draft], categories }).changes.filter((c) => c.rule.id === DRAFT).length;
    return { names, moves };
  }, [input, others, categories, vendors, expenses]);
  const change = (next: Partial<RuleInput>) => { setInput((v) => ({ ...v, ...next })); setProblem(null); };

  return (
    <form
      aria-label={rule ? `Edit rule for ${rule.vendor}` : "New rule"} className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const p = ruleProblem(input, others, categories);
        setProblem(p ?? (await onSave(input)));
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FieldLabel label="Paid to" required>
          <input value={input.vendor} maxLength={200} list={listId} autoComplete="off" onChange={(e) => change({ vendor: e.target.value })} placeholder="For example, Dectro" className={fieldControlClass()} />
          <datalist id={listId}>{vendors.map((v) => <option key={v} value={v} />)}</datalist>
        </FieldLabel>
        <FieldLabel label="Match">
          <select value={input.match} onChange={(e) => change({ match: e.target.value as RuleInput["match"] })} className={fieldControlClass()}>
            <option value="is">This exact name</option>
            <option value="contains">Any name with these words</option>
          </select>
        </FieldLabel>
        <FieldLabel label="File under" required className="sm:col-span-2">
          <select value={input.categoryKey} onChange={(e) => change({ categoryKey: e.target.value })} className={fieldControlClass()}>
            <option value="" disabled>Choose a category</option>
            {pickableCategories(categories).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
          </select>
        </FieldLabel>
      </div>
      {problem ? <p role="alert" className="text-sm text-danger-fg">{problem}</p> : null}
      <p aria-live="polite" className="text-sm text-fg-muted">{!reach ? "You see every expense a rule would move before anything changes." : reach.names.length === 0 ? "No expenses match yet. New ones will." : `Matches ${reach.names.slice(0, 3).join(", ")}${reach.names.length > 3 ? ` and ${reach.names.length - 3} more` : ""}. ${reach.moves ? `${plural(reach.moves, "expense")} would move.` : "They are already filed there."}`}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" pending={pending} busyLabel="Saving">{reach?.moves ? "Save and preview" : "Save rule"}</Button>
        {onCancel ? <Button onClick={onCancel}>Cancel</Button> : null}
      </div>
    </form>
  );
}
