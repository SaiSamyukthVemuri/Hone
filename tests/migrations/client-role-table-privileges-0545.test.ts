import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0545_revoke_client_role_table_ddl_privileges.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0545_revoke_client_role_table_ddl_privileges.down.sql", "utf8");

describe("0545 browser-role table privilege sweep release contract", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0545")).toBe(true);
  });
  it("wraps both directions in their own transaction with a lock timeout", () => {
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });
  it("revokes only the four non-row privileges, never a row privilege, policy or function grant", () => {
    const statements = up.replace(/^--.*$/gm, "").replace(/\$check\$[\s\S]*\$check\$;/, "");
    expect(statements).toMatch(/revoke truncate, references, trigger, maintain on all tables in schema public from anon, authenticated;/);
    expect(statements).toMatch(/alter default privileges for role postgres in schema public\s+revoke truncate, references, trigger, maintain on tables from anon, authenticated;/);
    expect(statements).toMatch(/revoke trigger on table public\.sessions, public\.session_blocks, public\.electrolysis_entries, public\.laser_entries\s+from service_role;/);
    expect(statements).not.toMatch(/\b(select|insert|update|delete)\b[^;]*\bon\b/i);
    expect(statements).not.toMatch(/\b(policy|function|grant)\b/i);
  });
  it("the down file refuses unless the database is in the 0545 end state", () => {
    expect(down).toMatch(/0545 down refuses to run/);
    expect(down).toMatch(/0545 down refuses to commit/);
  });
});
