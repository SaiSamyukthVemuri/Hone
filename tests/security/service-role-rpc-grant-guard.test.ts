import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A new function gets EXECUTE for PUBLIC (PostgreSQL) and for anon, authenticated and
// service_role (Supabase's ALTER DEFAULT PRIVILEGES). A function granted to service_role
// and not to authenticated is a service-role-only command, so every migration set must
// revoke it from public, anon AND authenticated by name. The authenticated-only half of
// this rule is tests/security/clinical-rpc-grant-guard.test.ts. A function of neither shape
// (granted to no role and not requiring auth.uid()) keeps every default unchecked.

const MIG_DIR = join(process.cwd(), "supabase/migrations");
const MUST_REVOKE = ["public", "anon", "authenticated"] as const;

type Migration = readonly [file: string, sql: string];

const stripComments = (sql: string) =>
  sql
    .split("\n")
    .map((l) => l.replace(/--.*$/, ""))
    .join("\n");

type Privileges = { granted: Map<string, Set<string>>; revoked: Map<string, Set<string>> };

/** Every `grant/revoke ... on function f1(...), f2(...) to/from r1, r2` statement, indexed by function. */
function privileges(code: readonly string[]): Privileges {
  const granted = new Map<string, Set<string>>();
  const revoked = new Map<string, Set<string>>();
  for (const sql of code) {
    const re = /\b(grant|revoke)\s+(?:all|execute)\b[^;]*?\bon\s+function\s+([^;]*?)\s+(?:to|from)\s+([^;]*)/gi;
    for (const m of sql.matchAll(re)) {
      const target = m[1].toLowerCase() === "grant" ? granted : revoked;
      const fns = [...m[2].matchAll(/(?:public\.)?(\w+)\s*\(/gi)].map((f) => f[1].toLowerCase());
      const roles = m[3].toLowerCase().match(/\b(public|anon|authenticated|service_role)\b/g) ?? [];
      for (const fn of fns) {
        const set = target.get(fn) ?? new Set<string>();
        roles.forEach((r) => set.add(r));
        target.set(fn, set);
      }
    }
  }
  return { granted, revoked };
}

/** Returns one line per service-role-only function that leaves a default grant in place. */
function serviceRoleGrantFaults(migrations: readonly Migration[]): { checked: number; faults: string[] } {
  const code = migrations.map(([f, sql]) => [f, stripComments(sql)] as const);
  const latest = new Map<string, { file: string; isTrigger: boolean }>();
  for (const [file, sql] of code) {
    const re = /create\s+(?:or\s+replace\s+)?function\s+public\.(\w+)\s*\(/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(sql)) !== null) {
      const after = sql.slice(re.lastIndex);
      const next = /create\s+(?:or\s+replace\s+)?function\s+public\./i.exec(after);
      const body = next ? after.slice(0, next.index) : after;
      latest.set(m[1], { file, isTrigger: /\breturns\s+trigger\b/i.test(body) });
    }
  }
  const { granted, revoked } = privileges(code.map(([, sql]) => sql));
  let checked = 0;
  const faults: string[] = [];
  for (const [fn, { file, isTrigger }] of latest) {
    if (isTrigger) continue;
    const to = granted.get(fn.toLowerCase());
    if (!to?.has("service_role") || to.has("authenticated")) continue;
    checked++;
    const missing = MUST_REVOKE.filter((role) => !revoked.get(fn.toLowerCase())?.has(role));
    if (missing.length) faults.push(`${file}: ${fn} is service-role-only but never revokes EXECUTE from ${missing.join(", ")}`);
  }
  return { checked, faults };
}

describe("service-role-only RPC grant guard", () => {
  it("every service-role-only function revokes EXECUTE from public, anon and authenticated", () => {
    const migrations = readdirSync(MIG_DIR)
      .filter((f) => /^\d{4}_.*\.sql$/.test(f))
      .sort()
      .map((f) => [f, readFileSync(join(MIG_DIR, f), "utf8")] as const);
    const { checked, faults } = serviceRoleGrantFaults(migrations);
    expect(checked).toBeGreaterThan(100);
    expect(faults).toEqual([]);
  });

  it("reports a function that keeps a default grant", () => {
    const fn = "create function public.worker_step() returns void language sql as $$ select 1 $$;";
    const ok: Migration = ["9001_ok.sql", `${fn}\nrevoke all on function public.worker_step() from public, anon, authenticated;\ngrant execute on function public.worker_step() to service_role;`];
    const leaky: Migration = ["9001_leaky.sql", `${fn}\nrevoke all on function public.worker_step() from public, anon;\ngrant execute on function public.worker_step() to service_role;`];
    expect(serviceRoleGrantFaults([ok]).faults).toEqual([]);
    expect(serviceRoleGrantFaults([leaky]).faults).toEqual([
      "9001_leaky.sql: worker_step is service-role-only but never revokes EXECUTE from authenticated",
    ]);
  });
});
