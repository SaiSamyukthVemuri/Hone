import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// 0656: source contract. Behaviour is proved in tests/db/price-change-notice-0656.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync(path, "utf8")));
const UP = read(`supabase/migrations/${fileForVersion("0656")}`);
const DOWN = read("supabase/rollbacks/0656_price_change_notice.down.sql");
const COMMANDS = ["public.owe_hone_price_change(uuid,text,integer,integer,date)", "public.hone_price_change_told(integer,integer,date)"];

describe("0656 price change notice", () => {
  it("exists once", () => expect(countVersion("0656")).toBe(1));

  it("both files run in their own transaction with a lock timeout", () => {
    for (const sql of [UP, DOWN]) {
      expect(sql.trimStart().startsWith(normalizeSql("begin; set local lock_timeout = '5s';"))).toBe(true);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("adds two commands, for the server only, and changes no saved row and no price", () => {
    expect(UP.match(/create function public\.\w+/g)).toHaveLength(COMMANDS.length);
    for (const command of COMMANDS) {
      expect(UP).toContain(normalizeSql(`revoke all on function ${command} from public, anon, authenticated, service_role;`));
      expect(UP).toContain(normalizeSql(`grant execute on function ${command} to service_role;`));
      expect(DOWN).toContain(normalizeSql(`drop function ${command};`));
    }
    expect(UP).not.toMatch(/\b(delete from|update public|drop table|create table)\b/);
  });

  it("only the operator's script calls them", () => {
    const script = readFileSync("scripts/billing/price-change-notice.mjs", "utf8");
    for (const command of ["owe_hone_price_change", "hone_price_change_told"]) expect(script).toContain(`db.rpc("${command}"`);
  });
});
