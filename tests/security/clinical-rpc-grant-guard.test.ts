import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
const MIG_DIR = join(process.cwd(), "supabase/migrations");
const DEFAULT_GRANTED_ROLES = ["public", "anon", "service_role"] as const;
const SERVICE_ROLE_CALLABLE: ReadonlyArray<{ fn: string; why: string }> = [
  { fn: "claim_calendar_sync_op", why: "0124 outbox worker — service-role only by design" },
  { fn: "record_calendar_sync_result", why: "0124 outbox worker — service-role only by design" },
  { fn: "copy_session_setup", why: "0157 provenance ledger — service_role-only RPC" },
];
type Created = {
  file: string;
  fn: string;
  requiresAuthUid: boolean;
  isTrigger: boolean;
  body: string;
};
function migrationFiles(): string[] {
  return readdirSync(MIG_DIR)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .sort();
}
function createdFunctions(file: string): Created[] {
  const sql = readFileSync(join(MIG_DIR, file), "utf8");
  const code = sql
    .split("\n")
    .map((l) => l.replace(/--.*$/, ""))
    .join("\n");
  const out: Created[] = [];
  const re = /create\s+(?:or\s+replace\s+)?function\s+public\.(\w+)\s*\(/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code)) !== null) {
    const next = re.lastIndex;
    const after = code.slice(next);
    const following = /create\s+(?:or\s+replace\s+)?function\s+public\./i.exec(after);
    const body = following ? after.slice(0, following.index) : after;
    out.push({
      file,
      fn: m[1],
      requiresAuthUid: /if\s+auth\.uid\(\)\s+is\s+null\s+then/i.test(body),
      isTrigger: /\breturns\s+trigger\b/i.test(body),
      body,
    });
  }
  return out;
}
describe("clinical RPC grant guard — authenticated-only commands", () => {
  const created = migrationFiles().flatMap(createdFunctions);
  const authOnly = created.filter(
    (c) =>
      c.requiresAuthUid &&
      !c.isTrigger &&
      !SERVICE_ROLE_CALLABLE.some((s) => s.fn === c.fn),
  );
  it("finds at least one authenticated-only command to check", () => {
    expect(authOnly.length).toBeGreaterThan(0);
    expect(authOnly.map((c) => c.fn)).toContain("create_laser_entry");
  });
  it("excludes trigger functions, which are not directly callable", () => {
    const triggers = created.filter((c) => c.isTrigger).map((c) => c.fn);
    expect(triggers).toContain("enforce_intake_terminal_immutability");
    expect(authOnly.map((c) => c.fn)).not.toContain(
      "enforce_intake_terminal_immutability",
    );
  });
  for (const role of DEFAULT_GRANTED_ROLES) {
    it(`every authenticated-only command revokes EXECUTE from ${role}`, () => {
      const missing: string[] = [];
      for (const c of authOnly) {
        const revoked = migrationFiles().some((f) => {
          const sql = readFileSync(join(MIG_DIR, f), "utf8")
            .split("\n")
            .map((l) => l.replace(/--.*$/, ""))
            .join(" ")
            .replace(/\s+/g, " ");
          const re = new RegExp(
            `revoke\\s+execute\\s+on\\s+function\\s+public\\.${c.fn}\\s*\\([^)]*\\)\\s*from\\s+${role}\\b`,
            "i",
          );
          return re.test(sql);
        });
        if (!revoked) missing.push(`${c.fn} (created in ${c.file})`);
      }
      expect(
        missing,
        `Supabase's ALTER DEFAULT PRIVILEGES grants EXECUTE to anon, authenticated ` +
          `AND service_role at create time, and PostgreSQL grants it to PUBLIC. An ` +
          `authenticated-only command must revoke from public, anon AND service_role ` +
          `explicitly, by name — granting to authenticated does not remove them. ` +
          `This was missed in 0129 (anon) and again in 0164 (service_role).`,
      ).toEqual([]);
    });
  }
  // Security: a function revoked from authenticated and never re-granted is an internal helper, callable only from another SECURITY DEFINER function.
  function isInternalHelper(fn: string): boolean {
    const revoked = migrationFiles().some((f) => {
      const sql = readFileSync(join(MIG_DIR, f), "utf8")
        .split("\n")
        .map((l) => l.replace(/--.*$/, ""))
        .join(" ")
        .replace(/\s+/g, " ");
      return new RegExp(
        `revoke\\s+execute\\s+on\\s+function\\s+public\\.${fn}\\s*\\([^)]*\\)\\s*from\\s+authenticated\\b`,
        "i",
      ).test(sql);
    });
    const granted = migrationFiles().some((f) => {
      const sql = readFileSync(join(MIG_DIR, f), "utf8")
        .split("\n")
        .map((l) => l.replace(/--.*$/, ""))
        .join(" ")
        .replace(/\s+/g, " ");
      return new RegExp(
        `grant\\s+execute\\s+on\\s+function\\s+public\\.${fn}\\s*\\([^)]*\\)\\s*to\\s+authenticated\\b`,
        "i",
      ).test(sql);
    });
    return revoked && !granted;
  }
  it("internal helpers are revoked from authenticated and never granted back", () => {
    for (const fn of [
      "assert_session_writable",
      "assert_block_in_session",
      "write_electrolysis_entry",
    ]) {
      expect(isInternalHelper(fn), `${fn} must be revoked from authenticated and not granted back`).toBe(true);
    }
  });
  it("every authenticated-only COMMAND grants EXECUTE to authenticated", () => {
    const missing: string[] = [];
    const normalised = migrationFiles().map((f) =>
      readFileSync(join(MIG_DIR, f), "utf8")
        .split("\n")
        .map((l) => l.replace(/--.*$/, ""))
        .join(" ")
        .replace(/\s+/g, " "),
    );
    for (const c of authOnly.filter((x) => !isInternalHelper(x.fn))) {
      const granted = normalised.some((sql) => {
        return new RegExp(
          `grant\\s+execute\\s+on\\s+function\\s+public\\.${c.fn}\\s*\\([^)]*\\)\\s*to\\s+authenticated\\b`,
          "i",
        ).test(sql);
      });
      if (!granted) missing.push(c.fn);
    }
    expect(missing).toEqual([]);
  }, 30_000);
  it("the service-role-callable exemption list is small, named and justified", () => {
    expect(SERVICE_ROLE_CALLABLE.length).toBeLessThanOrEqual(5);
    for (const e of SERVICE_ROLE_CALLABLE) {
      expect(e.why).toMatch(/\d{4}/);
      expect(e.why.length).toBeGreaterThan(20);
    }
  });
  it("create_laser_entry is NOT on the service-role-callable list", () => {
    expect(SERVICE_ROLE_CALLABLE.map((e) => e.fn)).not.toContain("create_laser_entry");
  });
});
