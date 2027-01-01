import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { migrationFiles } from "./helpers/migration-state";
import { transactionProblem } from "./helpers/sql-transaction";

// Every migration after 0416 ships an emergency down file in supabase/rollbacks, and every down file follows the same
// transaction rule as a migration (CLAUDE.md §5). Both held only by convention until this test. Rollback is still the
// last resort: the runbook prefers reverting the app and fixing forward (docs/runbooks/migration-first-process.md).
// LAST_WITHOUT_ROLLBACK is a fixed point in the past, not the current max: 0001-0416 are applied and frozen and most
// have no down file by design. It never moves and never trips on a new migration.
const LAST_WITHOUT_ROLLBACK = 416;

const ROLLBACKS = path.join(process.cwd(), "supabase/rollbacks");
const versionOf = (file: string) => Number(file.slice(0, 4));
const downFor = (migration: string) => path.join(ROLLBACKS, migration.replace(/\.sql$/, ".down.sql"));
const downFiles = () => readdirSync(ROLLBACKS).filter((f) => f.endsWith(".down.sql"));

describe("every migration after 0416 has a down file", () => {
  it("each migration from 0417 on has supabase/rollbacks/<same name>.down.sql", () => {
    const missing = migrationFiles()
      .filter((f) => versionOf(f) > LAST_WITHOUT_ROLLBACK)
      .filter((f) => !existsSync(downFor(f)));
    expect(missing).toEqual([]);
  });

  it("checks a non-empty set (the filter is not vacuous)", () => {
    expect(migrationFiles().filter((f) => versionOf(f) > LAST_WITHOUT_ROLLBACK).length).toBeGreaterThan(10);
  });

  it("every down file names a migration that exists, so a renumber cannot orphan one", () => {
    const names = new Set(migrationFiles());
    expect(downFiles().filter((d) => !names.has(d.replace(/\.down\.sql$/, ".sql")))).toEqual([]);
  });
});

describe("every down file runs in its own transaction with a lock timeout", () => {
  it("each down file opens begin/commit and arms set local lock_timeout inside it", () => {
    const problems = downFiles()
      .map((f) => ({ f, why: transactionProblem(readFileSync(path.join(ROLLBACKS, f), "utf8")) }))
      .filter((p) => p.why !== null)
      .map((p) => `${p.f}: ${p.why}`);
    expect(problems).toEqual([]);
  });

  it("checks a non-empty set", () => {
    expect(downFiles().length).toBeGreaterThan(50);
  });
});
