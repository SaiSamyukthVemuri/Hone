// Golden path: intake (client completes the wizard, practitioner reviews). The spec is tests/golden/models/intake.model.ts.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { latestCheckValues, latestSqlFunction } from "../../scripts/golden-paths.mjs";
import { check, mutate, type Machine } from "./machine";
import {
  FINAL_STEP,
  FINAL_STEP_OPERATIONS,
  GUARDS,
  OPERATIONS,
  STATUSES,
  WRITE_OUTCOMES,
  intakeModel as model,
  review,
  statusesOf,
  write,
  type World,
} from "./models/intake.model";

// One exhaustive run feeds every assertion below. "observe" never yields a successor: it records the outcome every
// write would return from each reachable state, so reachable outcomes come from the same exploration.
const seenOutcomes = new Set<string>();
const observed: Machine<World> = {
  ...model,
  actions: [
    ...model.actions,
    { name: "observe", next: (w) => (w.tabs.forEach((_, t) => OPERATIONS.forEach((op) => seenOutcomes.add(write(w, t, op, FINAL_STEP).outcome))), []) },
  ],
};
const full = check(observed, { statusOf: statusesOf });
const sqlOf = (name: string) => {
  const f = latestSqlFunction(name);
  if (!f) throw new Error(`no SQL definition for ${name}`);
  return f.text;
};
const valuesIn = (list: string) => [...list.matchAll(/'(\w+)'/g)].map((m) => m[1]).sort();

describe("intake spec: every reachable state", () => {
  it("holds every invariant and every action can fire", () => {
    expect(full.violation, full.violation?.trace.join("\n")).toBeNull();
    expect([...full.fired].sort()).toEqual(model.actions.map((a) => a.name).sort());
    expect(full.states).toBeGreaterThan(1000);
  });

  it("every write outcome the model declares is reachable", () => {
    expect([...seenOutcomes].sort()).toEqual([...WRITE_OUTCOMES].sort());
  });
});

describe("intake spec is tied to the real code", () => {
  it("status domain equals the client_intake_forms_status_check constraint", () => {
    expect(latestCheckValues({ constraint: "client_intake_forms_status_check", table: "client_intake_forms", column: "status" })?.values).toEqual([...STATUSES].sort());
  });

  it("the model's status edges equal the transitions the SQL allows", () => {
    const sqlEdges = new Set<string>();
    const writer = sqlOf("write_intake_revision");
    // The writer refuses any row whose status is not X, and its only status write is X -> 'submitted' on submit.
    const from = /if v_intake\.status <> '(\w+)' then\s*return query select 'terminal'/.exec(writer);
    const to = [...writer.matchAll(/status = case when p_operation = '(\w+)' then '(\w+)' else f\.status end/g)];
    expect(from).not.toBeNull();
    expect(to).toHaveLength(1);
    expect(to[0][1]).toBe("submit");
    expect(writer).toMatch(new RegExp(`and f\\.status = '${from![1]}'`));
    sqlEdges.add(`${from![1]}->${to[0][2]}`);
    // The trigger admits '-> reviewed' only from one status; every other status change needs the governed writer.
    const trig = sqlOf("enforce_intake_terminal_immutability");
    const rev = /if new\.status = '(\w+)' and old\.status is distinct from '\1' then\s*if old\.status <> '(\w+)' then\s*raise exception/.exec(trig);
    expect(rev).not.toBeNull();
    sqlEdges.add(`${rev![2]}->${rev![1]}`);
    const advance = sqlOf("advance_intake_revision");
    expect(advance).toMatch(new RegExp(`old\\.status = '${rev![2]}' and new\\.status = '${rev![1]}'\\) is not true`));
    expect([...full.edges].sort()).toEqual([...sqlEdges].sort());
  });

  it("the write command's operations, step rule and outcomes equal the model's", () => {
    const fn = sqlOf("write_intake_revision");
    expect(valuesIn(/p_operation not in \(([^)]*)\)/.exec(fn)![1])).toEqual([...OPERATIONS].sort());
    expect(fn).toMatch(new RegExp(`p_step not between 1 and ${FINAL_STEP}`));
    expect(valuesIn(/p_operation in \(([^)]*)\) and p_step <> (\d+)/.exec(fn)![1])).toEqual([...FINAL_STEP_OPERATIONS].sort());
    expect(Number(/p_operation in \([^)]*\) and p_step <> (\d+)/.exec(fn)![1])).toBe(FINAL_STEP);
    const literals = new Set([...fn.matchAll(/'(\w+)'::pg_catalog\.text/g)].map((m) => m[1]));
    for (const m of fn.matchAll(/then '(\w+)' else '(\w+)' end, v_revision/g)) (literals.add(m[1]), literals.add(m[2]));
    expect([...literals].sort()).toEqual([...WRITE_OUTCOMES, "invalid_request"].sort());
  });

  it("the write command checks deleted, status and revision in that order, and the UPDATE re-checks them", () => {
    const fn = sqlOf("write_intake_revision");
    const at = (re: RegExp) => fn.search(re);
    const order = [/f\.deleted_at is null\s+for update/, /v_intake\.status <> 'in_progress'/, /v_intake\.revision <> p_expected_revision/];
    expect(order.map(at).every((i) => i > 0)).toBe(true);
    expect(order.map(at)).toEqual([...order.map(at)].sort((a, b) => a - b));
    expect(fn).toMatch(/and f\.status = 'in_progress' and f\.revision = p_expected_revision/);
  });

  it("every update bumps the revision, and protected columns need the governed writer", () => {
    const fn = sqlOf("advance_intake_revision");
    expect(fn).toMatch(/new\.revision := old\.revision \+ 1/);
    expect(fn).toMatch(/p\.proowner/);
    expect(fn).toMatch(/new\.responses is distinct from old\.responses/);
    expect(fn).toMatch(/new\.submitted_at is distinct from old\.submitted_at/);
  });

  it("the immutability trigger freezes terminal rows for JWT callers", () => {
    const fn = sqlOf("enforce_intake_terminal_immutability");
    expect(fn).toMatch(/if old\.status = 'reviewed' and new\.status is distinct from 'reviewed' then\s*raise exception/);
    expect(fn).toMatch(/if old\.status in \('submitted', 'reviewed'\) then\s*if new\.responses is distinct from old\.responses then\s*raise exception/);
    expect(fn).toMatch(/if new\.status = 'in_progress' then\s*raise exception/);
    expect(fn).toMatch(/if old\.submitted_at is null then\s*raise exception/);
    const vis = readFileSync("supabase/migrations/0340_intake_terminal_identity_immutability.sql", "utf8");
    expect(vis).toMatch(/if auth\.uid\(\) is not null and old\.status in \('submitted', 'reviewed'\) then\s*raise exception/);
  });

  it("the review action and the create helpers keep the guards the model assumes", () => {
    const actions = readFileSync("app/(app)/clients/[id]/intake/actions.ts", "utf8");
    expect(actions).toMatch(/\.update\(\{\s*status: "reviewed",[\s\S]{0,400}?\.is\("deleted_at", null\)\s*\.eq\("status", "submitted"\)\s*\.not\("submitted_at", "is", null\)/);
    const queries = readFileSync("lib/intake/queries.ts", "utf8");
    expect(queries).toMatch(/existing\.status === "submitted" \|\| existing\.status === "reviewed"\)\) \{\s*return null;/);
    const reissue = /export async function createIntakeRequestForClient[\s\S]*?\n\}\n/.exec(queries)![0];
    expect(reissue).toMatch(/\.insert\(/);
    expect(reissue).not.toMatch(/\.update\(|\.delete\(|\.upsert\(/);
    const writer = readFileSync("lib/intake/write-revision.ts", "utf8");
    expect(writer).toMatch(/row\?\.outcome === "conflict"/);
    expect(writer).toMatch(/row\?\.outcome === "terminal"/);
  });
});

describe("broken specs must fail: the checker catches each bug class", () => {
  const writeWith = (op: "save" | "submit", steps: number[], g: Partial<typeof GUARDS>) => (w: World) =>
    w.tabs.flatMap((_, t) => steps.flatMap((s) => write(w, t, op, s, { ...GUARDS, ...g }).world ?? []));
  const cases: [string, Machine<World>, string][] = [
    [
      "review from in_progress",
      mutate(model, "review", (w) => w.forms.flatMap((f, i) => (f.status === "in_progress" && !f.deleted ? [{ ...w, forms: w.forms.map((x, j) => (j === i ? { ...x, status: "reviewed" as const, reviewedBy: true } : x)) }] : (review(w, i) ?? [])))),
      "ReviewedOnlyAfterSubmit",
    ],
    ["submit before the last step", mutate(model, "submit", writeWith("submit", [1], { finalStep: false })), "SubmittedAtFinalStep"],
    ["save writes a submitted row", mutate(model, "save", writeWith("save", [5], { status: false })), "TerminalFrozen"],
    ["save ignores the expected revision", mutate(model, "save", writeWith("save", [1, 5], { cas: false })), "NoLostUpdate"],
    [
      "a submitted row can be hidden",
      mutate(model, "toggleDeleted", (w) => w.forms.flatMap((f, i) => (f.revision < 3 ? [{ ...w, forms: w.forms.map((x, j) => (j === i ? { ...x, deleted: !x.deleted, revision: x.revision + 1 } : x)) }] : []))),
      "TerminalStaysVisible",
    ],
    [
      "reissue overwrites the latest row",
      mutate(model, "reissue", (w) => (w.forms.length === 0 ? [] : [{ ...w, forms: [...w.forms.slice(0, -1), { ...w.forms[0], status: "in_progress" as const, answers: 0, prev: 0, base: 0, step: 1, submittedAt: false, reviewedBy: false, deleted: false, frozen: null }] }])),
      "TerminalRowsPreserved",
    ],
  ];
  it.each(cases)("%s", (_name, mutant, invariant) => {
    const r = check(mutant);
    expect(r.violation?.invariant).toBe(invariant);
  });
});
