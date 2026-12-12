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

const DEFAULT_GRANTEES = ["public", "anon", "authenticated", "service_role"] as const;
const ROLE = /\b(public|anon|authenticated|service_role)\b/g;
const names = (list: string) => [...list.matchAll(/(?:public\.)?(\w+)\s*\(/gi)].map((f) => f[1].toLowerCase());

type Event =
  | { at: number; kind: "create"; fn: string; isTrigger: boolean }
  | { at: number; kind: "drop"; fns: string[] }
  | { at: number; kind: "grant" | "revoke"; fns: string[]; roles: string[] };

/**
 * Writes out `foreach fn in array array['sig', ...] loop execute format('revoke execute on function %s from role', fn)`
 * as one plain statement per signature, placed after the loop. Only a literal array and a single `%s` bound to the loop
 * variable are expanded; any other dynamic SQL is left unread.
 */
function expandStaticLoops(sql: string): string {
  const loop = /\bforeach\s+(\w+)\s+in\s+array\s+array\s*\[((?:\s*'[^']*'(?:::regprocedure)?\s*(?:,|(?=\])))+)\]\s*loop\b([\s\S]*?)\bend\s+loop\s*;/gi;
  return sql.replace(loop, (whole, v: string, list: string, body: string) => {
    const sigs = [...list.matchAll(/'([^']*)'/g)].map((m) => m[1]);
    const stmt = new RegExp(`\\bexecute\\s+format\\(\\s*'((?:grant|revoke)\\s+[^'%]*?\\bon\\s+function\\s+)%s(\\s+(?:to|from)\\s+[^'%]*)'\\s*,\\s*${v}\\s*\\)`, "gi");
    const expanded = [...body.matchAll(stmt)].flatMap((m) => sigs.map((sig) => `${m[1]}${sig}${m[2]};`));
    return expanded.length ? `${whole}\n${expanded.join("\n")}` : whole;
  });
}

/** The statements that change a function's EXECUTE privileges, in source order. */
function events(sql: string): Event[] {
  const out: Event[] = [];
  const create = /create\s+(?:or\s+replace\s+)?function\s+public\.(\w+)\s*\(/gi;
  for (const m of sql.matchAll(create)) {
    const after = sql.slice(m.index + m[0].length);
    const next = /create\s+(?:or\s+replace\s+)?function\s+public\./i.exec(after);
    const body = next ? after.slice(0, next.index) : after;
    out.push({ at: m.index, kind: "create", fn: m[1].toLowerCase(), isTrigger: /\breturns\s+trigger\b/i.test(body) });
  }
  for (const m of sql.matchAll(/\bdrop\s+function\s+(?:if\s+exists\s+)?([^;]*)/gi)) {
    out.push({ at: m.index, kind: "drop", fns: names(m[1]) });
  }
  const privilege = /\b(grant|revoke)\s+(?:all|execute)\b[^;]*?\bon\s+function\s+([^;]*?)\s+(?:to|from)\s+([^;]*)/gi;
  for (const m of sql.matchAll(privilege)) {
    const kind = m[1].toLowerCase() === "grant" ? "grant" : "revoke";
    out.push({ at: m.index, kind, fns: names(m[2]), roles: m[3].toLowerCase().match(ROLE) ?? [] });
  }
  return out.sort((a, b) => a.at - b.at);
}

type FunctionState = { file: string; isTrigger: boolean; acl: Set<string> | null; serviceRoleOnly: boolean };

/**
 * Replays every migration in order and returns one line per service-role-only function whose effective EXECUTE
 * privileges still include public, anon or authenticated. A newly created function starts from the default grantees,
 * so a drop and recreate must revoke again. A function is service-role-only from the latest migration that grants it
 * to service_role without also granting it to authenticated, anon or public; a later grant to one of those alone fails.
 */
function serviceRoleGrantFaults(migrations: readonly Migration[]): { checked: number; faults: string[] } {
  const state = new Map<string, FunctionState>();
  const get = (fn: string) => state.get(fn);
  for (const [file, raw] of migrations) {
    const grantedHere = new Map<string, Set<string>>();
    for (const e of events(expandStaticLoops(stripComments(raw)))) {
      if (e.kind === "create") {
        const prior = get(e.fn);
        const acl = prior?.acl ?? new Set<string>(DEFAULT_GRANTEES);
        state.set(e.fn, { file, isTrigger: e.isTrigger, acl, serviceRoleOnly: prior?.serviceRoleOnly ?? false });
      } else if (e.kind === "drop") {
        for (const fn of e.fns) {
          const s = get(fn);
          if (s) s.acl = null;
        }
      } else {
        for (const fn of e.fns) {
          const s = get(fn);
          if (!s?.acl) continue;
          for (const r of e.roles) {
            if (e.kind === "grant") s.acl.add(r);
            else s.acl.delete(r);
          }
          if (e.kind === "grant") {
            const set = grantedHere.get(fn) ?? new Set<string>();
            e.roles.forEach((r) => set.add(r));
            grantedHere.set(fn, set);
          }
        }
      }
    }
    for (const [fn, roles] of grantedHere) {
      const s = get(fn);
      if (s && roles.has("service_role")) s.serviceRoleOnly = !MUST_REVOKE.some((r) => roles.has(r));
    }
  }
  let checked = 0;
  const faults: string[] = [];
  for (const [fn, { file, isTrigger, acl, serviceRoleOnly }] of state) {
    if (!acl || isTrigger || !serviceRoleOnly) continue;
    checked++;
    const kept = MUST_REVOKE.filter((role) => acl.has(role));
    if (kept.length) faults.push(`${file}: ${fn} is service-role-only but still grants EXECUTE to ${kept.join(", ")}`);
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
      "9001_leaky.sql: worker_step is service-role-only but still grants EXECUTE to authenticated",
    ]);
  });

  const fn = "create function public.worker_step() returns void language sql as $$ select 1 $$;";
  const sealed: Migration = ["9001_sealed.sql", `${fn}\nrevoke all on function public.worker_step() from public, anon, authenticated;\ngrant execute on function public.worker_step() to service_role;`];

  it("reports a later migration that grants EXECUTE back to a forbidden role", () => {
    const regrant: Migration = ["9002_regrant.sql", "grant execute on function public.worker_step() to anon;"];
    expect(serviceRoleGrantFaults([sealed, regrant]).faults).toEqual([
      "9001_sealed.sql: worker_step is service-role-only but still grants EXECUTE to anon",
    ]);
  });

  it("reports a function dropped and recreated without revoking again", () => {
    const recreate: Migration = ["9002_recreate.sql", `drop function public.worker_step();\n${fn}\ngrant execute on function public.worker_step() to service_role;`];
    expect(serviceRoleGrantFaults([sealed, recreate]).faults).toEqual([
      "9002_recreate.sql: worker_step is service-role-only but still grants EXECUTE to public, anon, authenticated",
    ]);
  });

  const loopRevoke = (file: string): Migration => [
    file,
    `${fn}\ndo $$ declare fn text; begin\n  foreach fn in array array['public.worker_step()'] loop\n    execute format('revoke execute on function %s from public', fn);\n    execute format('revoke execute on function %s from anon', fn);\n    execute format('revoke execute on function %s from authenticated', fn);\n  end loop;\n  execute 'grant execute on function public.worker_step() to service_role';\nend $$;`,
  ];

  it("reads a revoke written as a format() loop over a literal array of signatures", () => {
    expect(serviceRoleGrantFaults([loopRevoke("9001_loop.sql")]).faults).toEqual([]);
  });

  it("reports a format() loop revoke followed by a later drop and recreate", () => {
    const recreate: Migration = ["9002_recreate.sql", `drop function public.worker_step();\n${fn}\ngrant execute on function public.worker_step() to service_role;`];
    expect(serviceRoleGrantFaults([loopRevoke("9001_loop.sql"), recreate]).faults).toEqual([
      "9002_recreate.sql: worker_step is service-role-only but still grants EXECUTE to public, anon, authenticated",
    ]);
  });

  it("accepts a drop and recreate that revokes again", () => {
    const recreate: Migration = ["9002_recreate.sql", `drop function public.worker_step();\n${sealed[1]}`];
    expect(serviceRoleGrantFaults([sealed, recreate]).faults).toEqual([]);
  });
});
