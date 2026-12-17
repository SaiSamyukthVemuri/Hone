import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { migrationFiles } from "./helpers/migration-state";
import { transactionProblem } from "./helpers/sql-transaction";

// CLAUDE.md §5: a migration opens its own `begin;` / `commit;` and arms `set local lock_timeout` INSIDE that
// transaction. `supabase db push` does not wrap a file in a transaction, so a bare `SET LOCAL` outside one emits
// 25P01 and never arms: the lock wait is then unbounded on a production table.
//
// Until this test the rule lived only in prose. Every migration from 0160 on follows it; 0001-0159 predate the rule and
// are applied and frozen (tests/migrations/applied-migration-bytes.test.ts), so they can never be changed to comply.
// HISTORICAL_LAST is a fixed point in the past, not the current max: it never moves and never trips on a new migration.
const HISTORICAL_LAST = 159;

const DIR = path.join(process.cwd(), "supabase/migrations");
const versionOf = (file: string) => Number(file.slice(0, 4));

describe("every migration after the historical set runs in its own transaction with a lock timeout", () => {
  it("each migration from 0160 on opens begin/commit and arms set local lock_timeout inside it", () => {
    const problems = migrationFiles()
      .filter((f) => versionOf(f) > HISTORICAL_LAST)
      .map((f) => ({ f, why: transactionProblem(readFileSync(path.join(DIR, f), "utf8")) }))
      .filter((p) => p.why !== null)
      .map((p) => `${p.f}: ${p.why}`);
    expect(problems).toEqual([]);
  });

  it("checks a non-empty set (the filter is not vacuous)", () => {
    expect(migrationFiles().filter((f) => versionOf(f) > HISTORICAL_LAST).length).toBeGreaterThan(100);
  });

  // The rule's own failure shapes, checked against the pure function (no bad file is written to the repo).
  it("rejects each failure shape and accepts the rule", () => {
    const ok = "begin;\nset local lock_timeout = '5s';\ncreate table public.t (id int);\ncommit;\n";
    expect(transactionProblem(ok)).toBeNull();
    expect(transactionProblem("-- begin;\nset local lock_timeout = '5s';\ncreate table t (id int);\n")).toMatch(/no `begin;`/);
    expect(transactionProblem("set local lock_timeout = '5s';\nbegin;\ncreate table t (id int);\ncommit;\n")).toMatch(/outside/);
    expect(transactionProblem("begin;\ncreate table t (id int);\ncommit;\n")).toMatch(/no `set local lock_timeout`/);
    expect(transactionProblem("begin;\nset local lock_timeout = '5s';\ncreate table t (id int);\n")).toMatch(/commit/);
    expect(transactionProblem("begin;\nset local lock_timeout = '5s';\ncreate function f() returns int language sql as $$ select 1; commit; $$;\n")).toMatch(/commit/);
  });

  // Transaction state is tracked across top-level statements: work must run inside the transaction that armed the
  // timeout. A `commit;` ends that transaction and resets the local setting.
  it("rejects work outside the transaction that holds the timeout", () => {
    const afterCommit = "begin;\nset local lock_timeout = '5s';\ncommit;\nalter table t add column x int;\ncommit;\n";
    expect(transactionProblem(afterCommit)).toMatch(/outside the transaction/);
    const between =
      "begin;\nset local lock_timeout = '5s';\ncreate table t (id int);\ncommit;\nset local lock_timeout = '5s';\nbegin;\nalter table t add column x int;\ncommit;\n";
    expect(transactionProblem(between)).toMatch(/outside the transaction/);
    const secondTx =
      "begin;\nset local lock_timeout = '5s';\ncreate table t (id int);\ncommit;\nbegin;\nalter table t add column x int;\ncommit;\n";
    expect(transactionProblem(secondTx)).toMatch(/before `set local lock_timeout`/);
    const beforeArm = "begin;\nalter table t add column x int;\nset local lock_timeout = '5s';\ncommit;\n";
    expect(transactionProblem(beforeArm)).toMatch(/before `set local lock_timeout`/);
    const workFirst = "create table t (id int);\nbegin;\nset local lock_timeout = '5s';\ncommit;\n";
    expect(transactionProblem(workFirst)).toMatch(/outside the transaction/);
    const otherSettingsFirst = "begin;\nset local statement_timeout = '60s';\nset local lock_timeout = '5s';\ncreate table t (id int);\ncommit;\n";
    expect(transactionProblem(otherSettingsFirst)).toBeNull();
  });

  // Only executable top-level statements count: text inside a function body, a string literal or a comment never arms
  // the migration's own lock timeout.
  it("does not accept a lock_timeout that is only inside a function body, a string or a comment", () => {
    const fnBody =
      "begin;\ncreate function public.f() returns void language plpgsql as $fn$\nbegin\n  set local lock_timeout = '5s';\nend;\n$fn$;\ncommit;\n";
    expect(transactionProblem(fnBody)).toMatch(/no `set local lock_timeout`/);
    const anonBody = "begin;\ncreate function public.g() returns void language sql as $$ set local lock_timeout = '5s'; $$;\ncommit;\n";
    expect(transactionProblem(anonBody)).toMatch(/no `set local lock_timeout`/);
    const literal = "begin;\nselect 'set local lock_timeout = 5s';\ncreate table t (id int);\ncommit;\n";
    expect(transactionProblem(literal)).toMatch(/no `set local lock_timeout`/);
    const comment = "begin;\n/* set local lock_timeout = '5s'; */\ncreate table t (id int);\ncommit;\n";
    expect(transactionProblem(comment)).toMatch(/no `set local lock_timeout`/);
    const both = fnBody.replace("begin;\n", "begin;\nset local lock_timeout = '5s';\n");
    expect(transactionProblem(both)).toBeNull();
  });
});
