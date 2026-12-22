import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0585_portal_part_paid_visits.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0585_portal_part_paid_visits.down.sql", "utf8");
const statements = up.replace(/^\s*--.*$/gm, "");

describe("0585 portal part-paid visits release contract", () => {
  it("wraps both directions in a transaction that arms its lock timeout", () => {
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
    expect(up.split("\n")[0]).toBe("-- ORDER: apply this BEFORE the application change ships");
  });

  it("names every browser role in the revoke and grants the server role only", () => {
    expect(up).toContain("revoke all privileges on function public.list_client_part_paid_visits(uuid, uuid) from public, anon, authenticated;");
    expect(statements.match(/\bgrant\b[^;]*;/gi)).toEqual(["grant execute on function public.list_client_part_paid_visits(uuid, uuid) to service_role;"]);
  });

  it("creates one read-only function: it writes no row, and never touches a portal switch", () => {
    expect(statements.match(/create (?:or replace )?\w+/gi)).toEqual(["create function"]);
    expect(statements).not.toMatch(/\b(insert into|update|delete from|alter table|truncate)\b/i);
    expect(statements).toMatch(/language sql stable security definer set search_path = pg_catalog, pg_temp/);
  });

  it("is the newest migration on this tree", () => {
    expect(isRepoMax("0585")).toBe(true);
  });

  it("the rollback drops it", () => {
    expect(down).toContain("drop function if exists public.list_client_part_paid_visits(uuid, uuid);");
  });
});
