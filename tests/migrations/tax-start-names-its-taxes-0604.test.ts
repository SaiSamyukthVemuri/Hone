import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { fileForVersion, isRepoMax } from "./helpers/migration-state";

// 0604: source contract. Behaviour is proved in tests/db/subscription-tax-names-0604.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync(path, "utf8")));
const UP = read(`supabase/migrations/${fileForVersion("0604")}`);
const DOWN = read("supabase/rollbacks/0604_tax_start_names_its_taxes.down.sql");
const n = (sql: string) => normalizeSql(sql);
const COMMANDS = ["public.owe_hone_tax_start(uuid,text,timestamptz,text[])", "public.hone_taxes_announced(uuid,timestamptz)"];

describe("0604 a tax_start email names its taxes", () => {
  it("is the newest migration", () => expect(isRepoMax("0604")).toBe(true));

  it("both files run in their own transaction with a lock timeout", () => {
    for (const sql of [UP, DOWN]) {
      expect(sql.trimStart().startsWith(n("begin; set local lock_timeout = '5s';"))).toBe(true);
      expect(sql.trimEnd().endsWith(n("commit;"))).toBe(true);
    }
  });

  it("adds two commands for the server only and touches nothing that is there", () => {
    expect(UP.match(/create function public\.\w+/g)).toHaveLength(2);
    for (const command of COMMANDS) {
      expect(UP).toContain(n(`revoke all on function ${command} from public, anon, authenticated, service_role;`));
      expect(UP).toContain(n(`grant execute on function ${command} to service_role;`));
      expect(DOWN).toContain(n(`drop function ${command};`));
    }
    expect(UP.match(/security definer set search_path = ''/g)).toHaveLength(2);
    expect(UP).not.toMatch(/\b(or replace|alter|drop|create (table|view|index|trigger|policy)|delete from|update public)\b/);
    expect(UP.match(/insert into public\.\w+/g)).toEqual(["insert into public.hone_subscription_notices"]);
  });
});
