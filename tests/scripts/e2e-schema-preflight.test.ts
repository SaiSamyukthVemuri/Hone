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

describe("1. compatible state passes", () => {
  it("identical migration sets pass", () => {
    const set = [m("0001", "init"), m("0002", "clients"), m("0003", "appointments")];
    const v = compareMigrationState(set, [...set]);
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.matched).toBe(3);
  });

  it("order does not matter — the comparison is by identity, not by sequence", () => {
    const checkout = [m("0001", "init"), m("0002", "clients")];
    const local = [m("0002", "clients"), m("0001", "init")];
    expect(compareMigrationState(checkout, local).ok).toBe(true);
  });
});

describe("2. local database ahead of the checkout fails closed", () => {
  it("a migration the checkout does not define is refused", () => {
    const checkout = [m("0001", "init"), m("0002", "clients")];
    const local = [...checkout, m("0003", "another_branches_feature")];
    const v = compareMigrationState(checkout, local);

    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(v.codes).toContain("LOCAL_AHEAD_OF_CHECKOUT");
    expect(v.localOnly).toEqual([m("0003", "another_branches_feature")]);
  });
});

describe("3. checkout ahead of the local database fails closed", () => {
  it("a migration the database has not applied is refused", () => {
    const checkout = [m("0001", "init"), m("0002", "clients"), m("0003", "new_feature")];
    const local = [m("0001", "init"), m("0002", "clients")];
    const v = compareMigrationState(checkout, local);

    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(v.codes).toContain("CHECKOUT_AHEAD_OF_LOCAL");
    expect(v.missingLocally).toEqual([m("0003", "new_feature")]);
  });
});

describe("4. unknown state fails closed, never open", () => {
  it("an empty checkout is unknown, not compatible", () => {
    const v = compareMigrationState([], [m("0001", "init")]);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.codes).toContain("STATE_UNAVAILABLE");
  });

  it("an empty database is unknown, not compatible", () => {
    const v = compareMigrationState([m("0001", "init")], []);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.codes).toContain("STATE_UNAVAILABLE");
  });

  it("both empty is unknown, not 'trivially equal'", () => {
    const v = compareMigrationState([], []);
    expect(v.ok).toBe(false);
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
  it("hosted host patterns are refused", () => {
    for (const url of [
      "postgresql://u:p@db.abcdefgh.supabase.co:5432/postgres",
      "postgresql://u:p@aws-0-us-east-1.pooler.supabase.com:6543/postgres",
      "postgresql://u:p@x.rds.amazonaws.com:5432/postgres",
      "postgresql://u:p@ep-x.neon.tech/postgres",
    ]) {
      expect(() => assertLoopbackDatabase(url, "test")).toThrow(/refuses to run/);
    }
  });

  it("any non-loopback host is refused even without a known hosted pattern", () => {
    expect(() => assertLoopbackDatabase("postgresql://u:p@10.0.0.5:5432/postgres", "test")).toThrow(
      /not loopback/,
    );
    expect(() => assertLoopbackDatabase("postgresql://u:p@db.internal:5432/postgres", "test")).toThrow(
      /not loopback/,
    );
  });

  it("loopback is permitted", () => {
    expect(() =>
      assertLoopbackDatabase("postgresql://postgres:postgres@127.0.0.1:54322/postgres", "test"),
    ).not.toThrow();
  });

  it("the lane's URL comes from the local-env LITERAL, not from an environment variable", () => {
    const setup = read("e2e/global-setup.ts");
    expect(setup).toMatch(/import \{ E2E_DB_URL \} from "\.\/helpers\/local-env"/);
    expect(setup).toMatch(/databaseUrl: E2E_DB_URL/);
    expect(setup).not.toMatch(/process\.env\.[A-Z_]*DB[A-Z_]*/);
  });
});

describe("6. the guard runs before any browser test can produce evidence", () => {
  it("every browser config wires the SAME globalSetup module", () => {
    for (const cfg of BROWSER_CONFIGS) {
      const src = read(cfg);
      expect(src, `${cfg} must declare globalSetup`).toMatch(/globalSetup:\s*"\.\/e2e\/global-setup"/);
    }
  });

  it("there is exactly one preflight implementation, not one per lane", () => {
    for (const cfg of BROWSER_CONFIGS) {
      const src = read(cfg);
      expect(src).not.toMatch(/compareMigrationState|schema_migrations|scanMigrations/);
    }
    const setup = read("e2e/global-setup.ts");
    expect(setup).toMatch(/runSchemaPreflight/);
  });

  it("globalSetup throws rather than warning — a warning is not a guard", () => {
    const guard = read("e2e/helpers/schema-preflight.ts");
    expect(guard).toMatch(/throw new Error\(\s*\n?\s*formatPreflightFailure/);

    const logic = guard
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
    expect(logic).not.toMatch(/SKIP_PREFLIGHT|FORCE_|BYPASS|ALLOW_MISMATCH/i);
    expect(logic).not.toMatch(/process\.env/);
  });
});

describe("7. no migration number is encoded as permanent truth", () => {
  it("the guard's logic contains no quoted four-digit migration literal", () => {
    const guard = read("e2e/helpers/schema-preflight.ts");
    const logic = guard
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
    const quotedFourDigits = logic.match(/["'`]\d{4}["'`]/g) ?? [];
    expect(quotedFourDigits, `found hardcoded version literal(s): ${quotedFourDigits.join(", ")}`).toEqual([]);
  });

  it("both sides are derived at run time, and the repo side uses the canonical scanner", () => {
    const guard = read("e2e/helpers/schema-preflight.ts");
    expect(guard).toMatch(/scripts\/migration-state\.mjs/);
    expect(guard).toMatch(/scanMigrations/);
    expect(guard).toMatch(/supabase_migrations\.schema_migrations/);
    expect(guard).not.toMatch(/readdirSync/);
  });

  it("it does not consult the hosted/production record — hosted is not local", () => {
    const guard = read("e2e/helpers/schema-preflight.ts");
    expect(guard).not.toMatch(/migration-state\.json|hosted_migration_max|readCanonicalRecord/);
  });
});

describe("negative control — the guard can actually go red", () => {
  it("MUTATION: a count-only comparison would pass a set that must fail", () => {
    const checkout = [m("0001", "init"), m("0002", "clients"), m("0003", "shared_top")];
    const local = [m("0001", "init"), m("0002", "different_migration"), m("0003", "shared_top")];

    expect(checkout.length).toBe(local.length);
    expect(checkout[checkout.length - 1].version).toBe(local[local.length - 1].version);

    const v = compareMigrationState(checkout, local);
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.codes).toContain("IDENTITY_MISMATCH");
      expect(v.identityMismatches).toEqual([
        { version: "0002", checkoutName: "clients", localName: "different_migration" },
      ]);
    }
  });

  it("MUTATION: a max-version-only comparison would pass a gap that must fail", () => {
    const checkout = [m("0001", "init"), m("0002", "middle"), m("0003", "top")];
    const local = [m("0001", "init"), m("0003", "top")];

    expect(checkout[checkout.length - 1].version).toBe(local[local.length - 1].version);

    const v = compareMigrationState(checkout, local);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.missingLocally).toEqual([m("0002", "middle")]);
  });

  it("the failure message names the offending migrations, not just a count", () => {
    const checkout = [m("0001", "init")];
    const local = [m("0001", "init"), m("0002", "someone_elses_feature")];
    const v = compareMigrationState(checkout, local);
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
    const guard = read("e2e/helpers/schema-preflight.ts");
    const sqlish = /\b(insert|update|delete|drop|alter|create|truncate|grant|revoke)\s+/i;
    const queries = guard.match(/"(select|insert|update|delete)[^"]*"/gi) ?? [];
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

    const swapped = [m("0001", "init"), m("0002", "other_branch"), m("0003", "top")];
    expect(fingerprintMigrationState(swapped)).not.toBe(fingerprintMigrationState(base));

    const missing = [m("0001", "init"), m("0003", "top")];
    expect(fingerprintMigrationState(missing)).not.toBe(fingerprintMigrationState(base));

    const added = [...base, m("0004", "someone_elses")];
    expect(fingerprintMigrationState(added)).not.toBe(fingerprintMigrationState(base));
  });

  it("the fingerprint is stable and order-independent", () => {
    const a = [m("0001", "init"), m("0002", "clients")];
    const b = [m("0002", "clients"), m("0001", "init")];
    expect(fingerprintMigrationState(a)).toBe(fingerprintMigrationState(b));
    expect(fingerprintMigrationState(a)).toBe(fingerprintMigrationState([...a]));
  });

  it("every browser config wires the shared teardown", () => {
    for (const cfg of BROWSER_CONFIGS) {
      expect(read(cfg), `${cfg} must declare globalTeardown`).toMatch(
        /globalTeardown:\s*"\.\/e2e\/global-teardown"/,
      );
    }
  });

  it("setup and teardown share ONE env-var name, not two literals", () => {
    const setup = read("e2e/global-setup.ts");
    const teardown = read("e2e/global-teardown.ts");
    expect(setup).toMatch(/SCHEMA_FINGERPRINT_ENV/);
    expect(teardown).toMatch(/SCHEMA_FINGERPRINT_ENV/);
    expect(setup).not.toMatch(/"HONE_E2E_SCHEMA_FINGERPRINT"/);
    expect(teardown).not.toMatch(/"HONE_E2E_SCHEMA_FINGERPRINT"/);
    expect(SCHEMA_FINGERPRINT_ENV).toBe("HONE_E2E_SCHEMA_FINGERPRINT");
  });

  it("teardown fails the run on a changed fingerprint, and says the results are not evidence", () => {
    const teardown = read("e2e/global-teardown.ts");
    expect(teardown).toMatch(/throw new Error/);
    expect(teardown).toMatch(/NOT evidence/i);
    expect(teardown).toMatch(/changed DURING this run/);
    expect(teardown).not.toMatch(/db reset --local`\s*$/m);
    expect(teardown).toMatch(/cannot prevent it/);
  });

  it("teardown stays silent when the preflight never reached its PASS path", () => {
    const teardown = read("e2e/global-teardown.ts");
    expect(teardown).toMatch(/if \(!expected\)/);
    expect(teardown).toMatch(/return;/);
  });

  it("the fingerprint carries no credential or connection string", () => {
    const fp = fingerprintMigrationState([m("0001", "init"), m("0002", "clients")]);
    expect(fp).toMatch(/^\d+:[0-9a-f]+$/);
    expect(fp).not.toMatch(/postgres|127\.0\.0\.1|@|:\/\//);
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

describe("9. the fingerprint refuses a replaced database", () => {
  it("control 1 — same DB, same migration set: PASSES", () => {
    expect(fingerprintDatabaseState(state(SET_A))).toBe(
      fingerprintDatabaseState(state([...SET_A])),
    );
  });

  it("control 2 — a different migration set: FAILS", () => {
    const withExtra = [...SET_A, m("0202", "waitlist_profile_and_sms_consent_authority")];
    expect(fingerprintDatabaseState(state(SET_A))).not.toBe(
      fingerprintDatabaseState(state(withExtra)),
    );
  });

  it("control 3 — reset to the SAME migration labels, different incarnation: FAILS", () => {
    const before = state(SET_A);
    const after = state([...SET_A], {
      publicTableOidLow: "24000",
      publicTableOidHigh: "29000",
      publicTableOidSum: "2600000",
      migrationTableOid: "23990",
      migrationSchemaOid: "23989",
    });
    expect(fingerprintMigrationState(before.migrations)).toBe(
      fingerprintMigrationState(after.migrations),
    );
    expect(fingerprintDatabaseState(before)).not.toBe(fingerprintDatabaseState(after));
  });

  it("control 5 — A -> B -> A during the suite still fails if the incarnation moved", () => {
    const start = state(SET_A);
    const endSameLabels = state([...SET_A], { publicTableOidSum: "9999999" });
    expect(fingerprintDatabaseState(start)).not.toBe(fingerprintDatabaseState(endSameLabels));
  });

  it("every limb of the incarnation is load-bearing", () => {
    const base = state(SET_A);
    const limbs: (keyof DatabaseIncarnation)[] = [
      "systemIdentifier",
      "databaseOid",
      "postmasterStartTime",
      "migrationSchemaOid",
      "migrationTableOid",
      "publicTableCount",
      "publicTableOidLow",
      "publicTableOidHigh",
      "publicTableOidSum",
    ];
    for (const limb of limbs) {
      const moved = state([...SET_A], { [limb]: "MOVED" } as Partial<DatabaseIncarnation>);
      expect(
        fingerprintDatabaseState(moved),
        `moving ${limb} alone did not change the fingerprint`,
      ).not.toBe(fingerprintDatabaseState(base));
    }
  });

  it("the incarnation is order-fixed, so it is never accidentally canonicalised", () => {
    const a = formatIncarnation(incarnation({ databaseOid: "1", systemIdentifier: "2" }));
    const b = formatIncarnation(incarnation({ databaseOid: "2", systemIdentifier: "1" }));
    expect(a).not.toBe(b);
  });
});

describe("10. control 4 — a reset between proof and recording cannot be accepted", () => {
  const preflight = read("e2e/helpers/schema-preflight.ts");
  const setup = read("e2e/global-setup.ts");
  const teardown = read("e2e/global-teardown.ts");

  it("the verdict carries the validated snapshot", () => {
    expect(preflight).toMatch(/ok:\s*true;\s*matched:\s*number;\s*state:\s*LocalDatabaseState/);
    expect(preflight).toMatch(/return \{ ok: true, matched: verdict\.matched, state \};/);
  });

  it("globalSetup fingerprints THAT snapshot and never re-reads", () => {
    expect(setup).toContain("fingerprintDatabaseState(verdict.state)");
    expect(setup).not.toContain("readLocalMigrationState");
    expect(setup).not.toContain("readLocalDatabaseState");
  });

  it("the setup reads the database exactly ONCE, via the preflight", () => {
    const reads = setup.match(/await\s+read[A-Za-z]*\(/g) ?? [];
    expect(reads, `globalSetup performs ${reads.length} direct database read(s)`).toHaveLength(0);
    expect(setup).toContain("runSchemaPreflight");
  });

  it("both hooks compare the SAME kind of fingerprint", () => {
    expect(setup).toContain("fingerprintDatabaseState");
    expect(teardown).toContain("fingerprintDatabaseState");
  });

  it("teardown COMPUTES the end fingerprint rather than echoing the start", () => {
    expect(teardown).toMatch(
      /actual\s*=\s*fingerprintDatabaseState\(\s*await\s+readLocalDatabaseState\(/,
    );
    expect(teardown).not.toMatch(/actual\s*=\s*expected/);
    expect(teardown).toContain("if (actual === expected) return;");
  });
});

describe("11. the incarnation read stays read-only and local", () => {
  const preflight = read("e2e/helpers/schema-preflight.ts");

  it("Postgres ENFORCES the read-only claim", () => {
    expect(preflight).toContain("begin transaction read only isolation level repeatable read");
  });

  it("no sentinel table, no write, no DDL", () => {
    const body = preflight.slice(preflight.indexOf("export async function readLocalDatabaseState"));
    for (const banned of ["insert into", "update ", "delete from", "create table", "drop ", "alter "]) {
      expect(body.toLowerCase(), `incarnation read contains "${banned}"`).not.toContain(banned);
    }
  });

  it("it reads identity Postgres already keeps, rather than inventing one", () => {
    expect(preflight).toContain("pg_control_system()");
    expect(preflight).toContain("pg_postmaster_start_time()");
    expect(preflight).toContain("to_regclass('supabase_migrations.schema_migrations')");
  });

  it("an unreadable limb is a failure, never a pass", () => {
    expect(preflight).toContain('throw new Error(`database incarnation could not be read');
  });

  it("it is still bounded to loopback", () => {
    const body = preflight.slice(preflight.indexOf("export async function readLocalDatabaseState"));
    expect(body).toContain("assertLoopbackDatabase(databaseUrl, lane)");
  });

  it("this repair did NOT quietly become per-worktree isolation", () => {
    const code = preflight
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join("\n")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).toContain("export async function readLocalDatabaseState");

    for (const spawner of [
      "child_process",
      "execFileSync",
      "execSync",
      "spawnSync",
      "spawn(",
      "exec(",
    ]) {
      expect(code, `preflight can invoke a process via ${spawner}`).not.toContain(spawner);
    }
    expect(code).not.toContain("db reset");
  });
});

describe("duplicate migration versions are malformed state, not a comparison", () => {
  const ok = (version: string, name: string) => ({ version, name });
  const CLEAN = [ok("0201", "a"), ok("0202", "b")];

  const expectRefused = (verdict: ReturnType<typeof compareMigrationState>, why: RegExp) => {
    expect(verdict.ok, "duplicate versions must never compare equal").toBe(false);
    if (verdict.ok) return;
    expect(verdict.codes).toContain("STATE_UNAVAILABLE");
    expect(verdict.unavailableReason ?? "").toMatch(why);
  };

  it("IDENTICAL duplicates on the local side are refused, not collapsed", () => {
    expectRefused(
      compareMigrationState(CLEAN, [ok("0201", "a"), ok("0202", "b"), ok("0202", "b")]),
      /local database repeats 0202/,
    );
  });

  it("IDENTICAL duplicates on the checkout side are refused too", () => {
    expectRefused(
      compareMigrationState([ok("0201", "a"), ok("0202", "b"), ok("0202", "b")], CLEAN),
      /checkout repeats 0202/,
    );
  });

  it("CONFLICTING duplicates are refused rather than silently resolved", () => {
    expectRefused(
      compareMigrationState(CLEAN, [ok("0201", "a"), ok("0202", "b"), ok("0202", "DIFFERENT")]),
      /local database repeats 0202/,
    );
  });

  it("ORDER does not change the refusal", () => {
    const first = compareMigrationState(CLEAN, [
      ok("0202", "DIFFERENT"),
      ok("0202", "b"),
      ok("0201", "a"),
    ]);
    const second = compareMigrationState(CLEAN, [
      ok("0201", "a"),
      ok("0202", "b"),
      ok("0202", "DIFFERENT"),
    ]);
    expect(first.ok).toBe(false);
    expect(second.ok).toBe(false);
    if (first.ok || second.ok) return;
    expect(first.unavailableReason).toBe(second.unavailableReason);
  });

  it("it does not pick first or last — neither identity is adopted", () => {
    const v = compareMigrationState(CLEAN, [
      ok("0201", "a"),
      ok("0202", "b"),
      ok("0202", "DIFFERENT"),
    ]);
    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(v.identityMismatches).toEqual([]);
    expect(v.codes).toEqual(["STATE_UNAVAILABLE"]);
  });

  it("BOTH sides duplicated names both sides in one refusal", () => {
    const v = compareMigrationState(
      [ok("0201", "a"), ok("0201", "a")],
      [ok("0202", "b"), ok("0202", "b")],
    );
    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(v.unavailableReason).toMatch(/checkout repeats 0201/);
    expect(v.unavailableReason).toMatch(/local database repeats 0202/);
  });

  it("the control: clean input on both sides still passes", () => {
    const v = compareMigrationState(CLEAN, CLEAN);
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.matched).toBe(2);
  });
});
