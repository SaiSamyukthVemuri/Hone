import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { fileForVersion, isRepoMax } from "./helpers/migration-state";

// 0605: source contract. Behaviour is proved in tests/db/admin-console-reads-0605.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync(path, "utf8")));
const UP = read(`supabase/migrations/${fileForVersion("0605")}`);
const DOWN = read("supabase/rollbacks/0605_admin_console_reads.down.sql");
const n = (sql: string) => normalizeSql(sql);
const COMMANDS = ["public.hone_admin_subscriptions(uuid)", "public.hone_admin_held_purchases()", "public.hone_admin_studio_facts(uuid)"];

describe("0605 what the operator's pages read", () => {
  it("is the newest migration", () => expect(isRepoMax("0605")).toBe(true));

  it("both files run in their own transaction with a lock timeout", () => {
    for (const sql of [UP, DOWN]) {
      expect(sql.trimStart().startsWith(n("begin; set local lock_timeout = '5s';"))).toBe(true);
      expect(sql.trimEnd().endsWith(n("commit;"))).toBe(true);
    }
  });

  it("adds three read-only commands for the server only and touches nothing that is there", () => {
    expect(UP.match(/create function public\.\w+/g)).toHaveLength(3);
    expect(UP.match(/language sql stable security definer set search_path = ''/g)).toHaveLength(3);
    for (const command of COMMANDS) {
      expect(UP).toContain(n(`revoke all on function ${command} from public, anon, authenticated, service_role;`));
      expect(UP).toContain(n(`grant execute on function ${command} to service_role;`));
      expect(DOWN).toContain(n(`drop function ${command};`));
    }
    expect(UP).not.toMatch(/\b(or replace|alter|drop|insert into|update public|delete from|create (table|view|index|trigger|policy))\b/);
  });

  it("reads each large table once for all studios, and only its own rows for one", () => {
    const reads = [["appointments", "updated_at"], ["sessions", "created_at"], ["session_blocks", "updated_at"]];
    for (const [table, column] of reads) {
      expect(UP).toMatch(new RegExp(`max\\(x\\.${column}\\)( ?as at)? ?from public\\.${table} x where p_studio is null group by x\\.studio_id`));
      expect(UP).toContain(`from public.${table} x where x.studio_id = p_studio group by x.studio_id`);
      expect(UP.split(`from public.${table} x`)).toHaveLength(3);
    }
  });

  it("no client, visit or amount is in an answer", () => {
    for (const answer of UP.match(/returns table ?\([^)]*\)/g)!) expect(answer).not.toMatch(/client|appointment_id|session|notes|amount|cents/);
  });
});
