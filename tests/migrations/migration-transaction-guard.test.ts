import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { migrationFiles } from "./helpers/migration-state";

const HISTORICAL_LAST = 159;

export function stripSqlComments(sql: string, blankBodies = false): string {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const rest = sql.slice(i);
    const dollar = rest.match(/^\$[A-Za-z_]*\$/);
    if (dollar) {
      const end = sql.indexOf(dollar[0], i + dollar[0].length);
      const stop = end === -1 ? sql.length : end + dollar[0].length;
      out += blankBodies ? `${dollar[0]}${dollar[0]}` : sql.slice(i, stop);
      i = stop;
    } else if (sql[i] === "'") {
      let j = i + 1;
      while (j < sql.length && !(sql[j] === "'" && sql[j + 1] !== "'")) j += sql[j] === "'" ? 2 : 1;
      out += blankBodies ? "''" : sql.slice(i, j + 1);
      i = j + 1;
    } else if (rest.startsWith("--")) {
      const nl = sql.indexOf("\n", i);
      i = nl === -1 ? sql.length : nl;
    } else if (rest.startsWith("/*")) {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? sql.length : end + 2;
    } else {
      out += sql[i++];
    }
  }
  return out;
}

export function transactionProblem(sql: string): string | null {
  const statements = stripSqlComments(sql, true)
    .toLowerCase()
    .split(";")
    .map((st) => st.trim().replace(/\s+/g, " "))
    .filter((st) => st !== "");
  const isBegin = (st: string) => /^(begin|start transaction)\b/.test(st);
  const isEnd = (st: string) => /^(commit|end|rollback|abort)\b/.test(st);
  const isLock = (st: string) => /^set local lock_timeout\b/.test(st);
  const isSetting = (st: string) => /^(set|reset)\b/.test(st);

  if (!statements.some(isBegin)) return "no `begin;` of its own";
  if (!/^(commit|end)\b/.test(statements[statements.length - 1])) return "does not end with `commit;`";
  if (!statements.some(isLock)) return "no `set local lock_timeout`";

  let inTx = false;
  let armed = false;
  for (const st of statements) {
    const shown = `\`${st.slice(0, 40)}\``;
    if (isBegin(st)) {
      if (inTx) return `${shown} opens a transaction inside another`;
      inTx = true;
      armed = false;
    } else if (isEnd(st)) {
      if (!inTx) return `${shown} is outside the transaction`;
      inTx = false;
      armed = false;
    } else if (isLock(st)) {
      if (!inTx) return "`set local lock_timeout` is outside the transaction, so it never arms";
      armed = true;
    } else if (!inTx) {
      return `${shown} runs outside the transaction, with no lock timeout`;
    } else if (!armed && !isSetting(st)) {
      return `${shown} runs before \`set local lock_timeout\` arms in its transaction`;
    }
  }
  return null;
}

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

  it("rejects each failure shape and accepts the rule", () => {
    const ok = "begin;\nset local lock_timeout = '5s';\ncreate table public.t (id int);\ncommit;\n";
    expect(transactionProblem(ok)).toBeNull();
    expect(transactionProblem("-- begin;\nset local lock_timeout = '5s';\ncreate table t (id int);\n")).toMatch(/no `begin;`/);
    expect(transactionProblem("set local lock_timeout = '5s';\nbegin;\ncreate table t (id int);\ncommit;\n")).toMatch(/outside/);
    expect(transactionProblem("begin;\ncreate table t (id int);\ncommit;\n")).toMatch(/no `set local lock_timeout`/);
    expect(transactionProblem("begin;\nset local lock_timeout = '5s';\ncreate table t (id int);\n")).toMatch(/commit/);
    expect(transactionProblem("begin;\nset local lock_timeout = '5s';\ncreate function f() returns int language sql as $$ select 1; commit; $$;\n")).toMatch(/commit/);
  });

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
