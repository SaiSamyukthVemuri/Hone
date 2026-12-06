import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  assertLoopbackDatabase,
  compareMigrationState,
  fingerprintMigrationState,
  fingerprintDatabaseState,
  formatIncarnation,
  formatPreflightFailure,
  SCHEMA_FINGERPRINT_ENV,
  type DatabaseIncarnation,
  type LocalDatabaseState,
  type MigrationIdentity,
} from "../../e2e/helpers/schema-preflight";
function read(rel: string): string {
  return readFileSync(path.resolve(__dirname, "../..", rel), "utf8");
}
const m = (version: string, name: string): MigrationIdentity => ({ version, name });
const BROWSER_CONFIGS = [
  "playwright.config.ts",
  "playwright.payment.config.ts",
  "playwright.mobile.config.ts",
  "playwright.google.config.ts",
];
const GUARD = read("e2e/helpers/schema-preflight.ts");
const SETUP = read("e2e/global-setup.ts");
const TEARDOWN = read("e2e/global-teardown.ts");
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
describe("2-3. either side ahead of the other, or a differing identity, fails closed", () => {
  it.each([
    [
      "MUTATION: a same-count, same-top set with a different identity (count-only would pass it)",
      [m("0001", "init"), m("0002", "clients"), m("0003", "shared_top")],
      [m("0001", "init"), m("0002", "different_migration"), m("0003", "shared_top")],
      "IDENTITY_MISMATCH",
      { identityMismatches: [{ version: "0002", checkoutName: "clients", localName: "different_migration" }] },
    ],
    [
      "MUTATION: a gap below the same top (a max-version-only comparison would pass it)",
      [m("0001", "init"), m("0002", "middle"), m("0003", "top")],
      [m("0001", "init"), m("0003", "top")],
      "CHECKOUT_AHEAD_OF_LOCAL",
      { missingLocally: [m("0002", "middle")] },
    ],
    [
      "a migration the checkout does not define",
      [m("0001", "init")],
      [m("0001", "init"), m("0003", "another_branches_feature")],
      "LOCAL_AHEAD_OF_CHECKOUT",
      { localOnly: [m("0003", "another_branches_feature")] },
    ],
    [
      "a migration the database has not applied",
      [m("0001", "init"), m("0003", "new_feature")],
      [m("0001", "init")],
      "CHECKOUT_AHEAD_OF_LOCAL",
      { missingLocally: [m("0003", "new_feature")] },
    ],
  ])("%s is refused", (_name, checkout, local, code, detail) => {
    const v = compareMigrationState(checkout, local);
    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(v.codes).toContain(code);
    expect(v).toMatchObject(detail);
  });
});
describe("4. unknown state fails closed, never open", () => {
  it.each([
    ["an empty checkout", [], [m("0001", "init")]],
    ["an empty database", [m("0001", "init")], []],
    ["both empty (not 'trivially equal')", [], []],
  ])("%s is unknown, not compatible", (_name, checkout, local) => {
    const v = compareMigrationState(checkout, local);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.codes).toContain("STATE_UNAVAILABLE");
  });
  it("an unreadable database surfaces as a failure with an actionable reason", () => {
    const msg = formatPreflightFailure(
      { lane: "browser e2e (local stack)", databaseUrl: "postgresql://x@127.0.0.1:54322/postgres" },
      { branch: "feat/x", sha: "abc1234", checkoutCount: 5, localCount: 0 },
      {
        ok: false,
        codes: ["STATE_UNAVAILABLE"],
        localOnly: [],
        missingLocally: [],
        identityMismatches: [],
        unavailableReason: "the local database could not be read. Is the local Supabase stack running (supabase start)?",
      },
    );
    expect(msg).toContain("E2E SCHEMA PREFLIGHT FAILED");
    expect(msg).toContain("could not be read");
    expect(msg).toContain("Do not continue browser E2E against this stack.");
  });
});
describe("5. no hosted database is reachable through this path", () => {
  it.each([
    ["postgresql://u:p@db.abcdefgh.supabase.co:5432/postgres", /refuses to run/],
    ["postgresql://u:p@aws-0-us-east-1.pooler.supabase.com:6543/postgres", /refuses to run/],
    ["postgresql://u:p@x.rds.amazonaws.com:5432/postgres", /refuses to run/],
    ["postgresql://u:p@ep-x.neon.tech/postgres", /refuses to run/],
    ["postgresql://u:p@10.0.0.5:5432/postgres", /not loopback/],
    ["postgresql://u:p@db.internal:5432/postgres", /not loopback/],
  ])("%s is refused", (url, why) => {
    expect(() => assertLoopbackDatabase(url, "test")).toThrow(why);
  });
  it("loopback is permitted", () => {
    expect(() =>
      assertLoopbackDatabase("postgresql://postgres:postgres@127.0.0.1:54322/postgres", "test"),
    ).not.toThrow();
  });
  it("the lane's URL comes from the local-env LITERAL, not from an environment variable", () => {
    expect(SETUP).toMatch(/import \{ E2E_DB_URL \} from "\.\/helpers\/local-env"/);
    expect(SETUP).toMatch(/databaseUrl: E2E_DB_URL/);
    expect(SETUP).not.toMatch(/process\.env\.[A-Z_]*DB[A-Z_]*/);
  });
});
describe("6. the guard runs before any browser test can produce evidence", () => {
  it("every browser config wires the SAME globalSetup and teardown, and no preflight of its own", () => {
    for (const cfg of BROWSER_CONFIGS) {
      const src = read(cfg);
      expect(src, `${cfg} must declare globalSetup`).toMatch(/globalSetup:\s*"\.\/e2e\/global-setup"/);
      expect(src, `${cfg} must declare globalTeardown`).toMatch(/globalTeardown:\s*"\.\/e2e\/global-teardown"/);
      expect(src).not.toMatch(/compareMigrationState|schema_migrations|scanMigrations/);
    }
    expect(SETUP).toMatch(/runSchemaPreflight/);
  });
  it("globalSetup throws rather than warning — a warning is not a guard", () => {
    expect(GUARD).toMatch(/throw new Error\(\s*\n?\s*formatPreflightFailure/);
    const logic = stripComments(GUARD);
    expect(logic).not.toMatch(/SKIP_PREFLIGHT|FORCE_|BYPASS|ALLOW_MISMATCH/i);
    expect(logic).not.toMatch(/process\.env/);
  });
});
describe("7. no migration number is encoded as permanent truth", () => {
  it("the guard's logic contains no quoted four-digit migration literal", () => {
    const quotedFourDigits = stripComments(GUARD).match(/["'`]\d{4}["'`]/g) ?? [];
    expect(quotedFourDigits, `found hardcoded version literal(s): ${quotedFourDigits.join(", ")}`).toEqual([]);
  });
  it("both sides are derived at run time via the canonical scanner, never the hosted record", () => {
    expect(GUARD).toMatch(/scripts\/migration-state\.mjs/);
    expect(GUARD).toMatch(/scanMigrations/);
    expect(GUARD).toMatch(/supabase_migrations\.schema_migrations/);
    expect(GUARD).not.toMatch(/readdirSync/);
    expect(GUARD).not.toMatch(/migration-state\.json|hosted_migration_max|readCanonicalRecord/);
  });
});
describe("negative control — the guard can actually go red", () => {
  it("the failure message names the offending migrations, not just a count", () => {
    const v = compareMigrationState([m("0001", "init")], [m("0001", "init"), m("0002", "someone_elses_feature")]);
    expect(v.ok).toBe(false);
    if (v.ok) return;
    const msg = formatPreflightFailure(
      { lane: "browser e2e (local stack)", databaseUrl: "postgresql://x@127.0.0.1:54322/postgres" },
      { branch: "feat/x", sha: "abc1234", checkoutCount: 1, localCount: 2 },
      v,
    );
    expect(msg).toContain("0002_someone_elses_feature");
    expect(msg).toContain("does not define");
    expect(msg).toContain("will NOT reset the stack");
    expect(msg).not.toMatch(/db reset|supabase db reset/);
  });
});
describe("containment — the guard never mutates the database", () => {
  it("it issues no DDL or DML of any kind", () => {
    const sqlish = /\b(insert|update|delete|drop|alter|create|truncate|grant|revoke)\s+/i;
    const queries = GUARD.match(/"(select|insert|update|delete)[^"]*"/gi) ?? [];
    expect(queries.length).toBeGreaterThan(0);
    for (const q of queries) {
      expect(q.toLowerCase().startsWith('"select')).toBe(true);
      expect(q.replace(/^"select/i, "")).not.toMatch(sqlish);
    }
  });
});
describe("8. the run is re-verified at the END, not only at the start", () => {
  it("the fingerprint is content-sensitive, not a count or a maximum", () => {
    const base = [m("0001", "init"), m("0002", "clients"), m("0003", "top")];
    for (const other of [
      [m("0001", "init"), m("0002", "other_branch"), m("0003", "top")],
      [m("0001", "init"), m("0003", "top")],
      [...base, m("0004", "someone_elses")],
    ]) {
      expect(fingerprintMigrationState(other)).not.toBe(fingerprintMigrationState(base));
    }
  });
  it("the fingerprint is stable, order-independent and carries no credential or connection string", () => {
    const a = [m("0001", "init"), m("0002", "clients")];
    const fp = fingerprintMigrationState(a);
    expect(fingerprintMigrationState([...a].reverse())).toBe(fp);
    expect(fp).toMatch(/^\d+:[0-9a-f]+$/);
    expect(fp).not.toMatch(/postgres|127\.0\.0\.1|@|:\/\//);
  });
  it("setup and teardown share ONE env-var name, not two literals", () => {
    for (const src of [SETUP, TEARDOWN]) {
      expect(src).toMatch(/SCHEMA_FINGERPRINT_ENV/);
      expect(src).not.toMatch(/"HONE_E2E_SCHEMA_FINGERPRINT"/);
    }
    expect(SCHEMA_FINGERPRINT_ENV).toBe("HONE_E2E_SCHEMA_FINGERPRINT");
  });
  it("teardown fails the run on a changed fingerprint, and stays silent when the preflight never passed", () => {
    expect(TEARDOWN).toMatch(/throw new Error/);
    expect(TEARDOWN).toMatch(/NOT evidence/i);
    expect(TEARDOWN).toMatch(/changed DURING this run/);
    expect(TEARDOWN).not.toMatch(/db reset --local`\s*$/m);
    expect(TEARDOWN).toMatch(/cannot prevent it/);
    expect(TEARDOWN).toMatch(/if \(!expected\)/);
    expect(TEARDOWN).toMatch(/return;/);
  });
});
function incarnation(over: Partial<DatabaseIncarnation> = {}): DatabaseIncarnation {
  return {
    systemIdentifier: "7686678812421562407",
    databaseOid: "5",
    postmasterStartTime: "2026-09-18 01:19:39.885595+00",
    migrationSchemaOid: "18512",
    migrationTableOid: "18513",
    publicTableCount: "96",
    publicTableOidLow: "18520",
    publicTableOidHigh: "23676",
    publicTableOidSum: "2020304",
    ...over,
  };
}
const state = (
  migrations: MigrationIdentity[],
  over: Partial<DatabaseIncarnation> = {},
): LocalDatabaseState => ({ migrations, incarnation: incarnation(over) });
const SET_A = [m("0200", "waitlist_redeemed_unbooked_exit"), m("0201", "waitlist_exit_authority_contraction")];
const fpA = () => fingerprintDatabaseState(state(SET_A));
describe("9. the fingerprint refuses a replaced database", () => {
  it("control 1 — same DB, same migration set: PASSES", () => {
    expect(fingerprintDatabaseState(state([...SET_A]))).toBe(fpA());
  });
  it("control 2 — a different migration set: FAILS", () => {
    const withExtra = [...SET_A, m("0202", "waitlist_profile_and_sms_consent_authority")];
    expect(fingerprintDatabaseState(state(withExtra))).not.toBe(fpA());
  });
  it("control 3 — reset to the SAME migration labels, different incarnation: FAILS", () => {
    const after = state([...SET_A], {
      publicTableOidLow: "24000",
      publicTableOidHigh: "29000",
      publicTableOidSum: "2600000",
      migrationTableOid: "23990",
      migrationSchemaOid: "23989",
    });
    expect(fingerprintMigrationState(after.migrations)).toBe(fingerprintMigrationState(SET_A));
    expect(fingerprintDatabaseState(after)).not.toBe(fpA());
  });
  it("every limb of the incarnation is load-bearing (control 5: A -> B -> A still fails if it moved)", () => {
    for (const limb of Object.keys(incarnation()) as (keyof DatabaseIncarnation)[]) {
      const moved = state([...SET_A], { [limb]: "MOVED" } as Partial<DatabaseIncarnation>);
      expect(
        fingerprintDatabaseState(moved),
        `moving ${limb} alone did not change the fingerprint`,
      ).not.toBe(fpA());
    }
    expect(Object.keys(incarnation())).toHaveLength(9);
  });
  it("the incarnation is order-fixed, so it is never accidentally canonicalised", () => {
    const a = formatIncarnation(incarnation({ databaseOid: "1", systemIdentifier: "2" }));
    const b = formatIncarnation(incarnation({ databaseOid: "2", systemIdentifier: "1" }));
    expect(a).not.toBe(b);
  });
});
describe("10. control 4 — a reset between proof and recording cannot be accepted", () => {
  it("the verdict carries the validated snapshot, which globalSetup fingerprints without re-reading", () => {
    expect(GUARD).toMatch(/ok:\s*true;\s*matched:\s*number;\s*state:\s*LocalDatabaseState/);
    expect(GUARD).toMatch(/return \{ ok: true, matched: verdict\.matched, state \};/);
    expect(SETUP).toContain("fingerprintDatabaseState(verdict.state)");
    expect(SETUP).not.toContain("readLocalMigrationState");
    expect(SETUP).not.toContain("readLocalDatabaseState");
    const reads = SETUP.match(/await\s+read[A-Za-z]*\(/g) ?? [];
    expect(reads, `globalSetup performs ${reads.length} direct database read(s)`).toHaveLength(0);
  });
  it("teardown COMPUTES the same kind of end fingerprint rather than echoing the start", () => {
    expect(TEARDOWN).toMatch(
      /actual\s*=\s*fingerprintDatabaseState\(\s*await\s+readLocalDatabaseState\(/,
    );
    expect(TEARDOWN).not.toMatch(/actual\s*=\s*expected/);
    expect(TEARDOWN).toContain("if (actual === expected) return;");
  });
});
describe("11. the incarnation read stays read-only and local", () => {
  const body = GUARD.slice(GUARD.indexOf("export async function readLocalDatabaseState"));
  it("Postgres ENFORCES the read-only claim, with no sentinel table, write or DDL", () => {
    expect(GUARD).toContain("begin transaction read only isolation level repeatable read");
    for (const banned of ["insert into", "update ", "delete from", "create table", "drop ", "alter "]) {
      expect(body.toLowerCase(), `incarnation read contains "${banned}"`).not.toContain(banned);
    }
  });
  it("it reads identity Postgres already keeps, fails on an unreadable limb, and stays on loopback", () => {
    expect(GUARD).toContain("pg_control_system()");
    expect(GUARD).toContain("pg_postmaster_start_time()");
    expect(GUARD).toContain("to_regclass('supabase_migrations.schema_migrations')");
    expect(GUARD).toContain('throw new Error(`database incarnation could not be read');
    expect(body).toContain("assertLoopbackDatabase(databaseUrl, lane)");
  });
  it("this repair did NOT quietly become per-worktree isolation", () => {
    const code = GUARD
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join("\n")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).toContain("export async function readLocalDatabaseState");
    for (const spawner of ["child_process", "execFileSync", "execSync", "spawnSync", "spawn(", "exec("]) {
      expect(code, `preflight can invoke a process via ${spawner}`).not.toContain(spawner);
    }
    expect(code).not.toContain("db reset");
  });
});
describe("duplicate migration versions are malformed state, not a comparison", () => {
  const ok = (version: string, name: string) => ({ version, name });
  const CLEAN = [ok("0201", "a"), ok("0202", "b")];
  const DUP = [ok("0201", "a"), ok("0202", "b"), ok("0202", "b")];
  const CONFLICT = [ok("0201", "a"), ok("0202", "b"), ok("0202", "DIFFERENT")];
  it.each([
    ["IDENTICAL duplicates on the local side", CLEAN, DUP, [/local database repeats 0202/]],
    ["IDENTICAL duplicates on the checkout side", DUP, CLEAN, [/checkout repeats 0202/]],
    ["CONFLICTING duplicates", CLEAN, CONFLICT, [/local database repeats 0202/]],
    [
      "BOTH sides duplicated",
      [ok("0201", "a"), ok("0201", "a")],
      [ok("0202", "b"), ok("0202", "b")],
      [/checkout repeats 0201/, /local database repeats 0202/],
    ],
  ])("%s are refused, not collapsed or resolved", (_name, checkout, local, reasons) => {
    const verdict = compareMigrationState(checkout, local);
    expect(verdict.ok, "duplicate versions must never compare equal").toBe(false);
    if (verdict.ok) return;
    expect(verdict.codes).toContain("STATE_UNAVAILABLE");
    for (const why of reasons) expect(verdict.unavailableReason ?? "").toMatch(why);
  });
  it("ORDER does not change the refusal, and neither identity is adopted", () => {
    const first = compareMigrationState(CLEAN, [ok("0202", "DIFFERENT"), ok("0202", "b"), ok("0201", "a")]);
    const second = compareMigrationState(CLEAN, CONFLICT);
    expect(first.ok).toBe(false);
    expect(second.ok).toBe(false);
    if (first.ok || second.ok) return;
    expect(first.unavailableReason).toBe(second.unavailableReason);
    expect(second.identityMismatches).toEqual([]);
    expect(second.codes).toEqual(["STATE_UNAVAILABLE"]);
  });
  it("the control: clean input on both sides still passes, compared by identity, not by sequence", () => {
    const v = compareMigrationState(CLEAN, [...CLEAN].reverse());
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.matched).toBe(2);
  });
});
