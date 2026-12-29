import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { countVersion } from "./helpers/migration-state";

// 0601: source contract. Behaviour is proved in tests/db/existing-studio-plan-0601.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync("supabase/" + path, "utf8")));
const UP = read("migrations/0601_plan_for_an_existing_studio.sql");
const DOWN = read("rollbacks/0601_plan_for_an_existing_studio.down.sql");
const REPLACED = ["apply_hone_billing_invoice(", "resolve_held_hone_signup("];

describe("0601, a plan for the studio an owner has", () => {
  it("exists once", () => expect(countVersion("0601")).toBe(1));

  it("both ways open their own transaction and refuse an unknown body of a function they change", () => {
    for (const sql of [UP, DOWN]) {
      expect(sql.trimStart().startsWith(normalizeSql("begin; set local lock_timeout = '5s';"))).toBe(true);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
      expect(sql).toMatch(/raise exception '0601[^']*: % differs from the reviewed implementation'/);
      for (const name of REPLACED) expect(sql.split("('public." + name)).toHaveLength(2);
    }
  });

  it("writes no row for a studio, and only the server may call the new commands", () => {
    const outside = UP.replace(/create function[\s\S]*?end \$\$;/g, "");
    expect(outside).not.toMatch(/insert into public\.(?!hone_signup_attempts)|update public\.studios/);
    for (const call of ["hone_lock_studio_plan(uuid)", "hone_finish_studio_plan(uuid,text,text,text)", "claim_hone_studio_plan(uuid,uuid,text,uuid,text,text)", "use_hone_checkout_for_another_studio(uuid,uuid,uuid)", "hone_held_purchase(uuid)"]) {
      expect(UP.match(/revoke all on function ([^;]*?)from public,anon,authenticated,service_role;/)![1]).toContain("public." + call);
    }
    expect(UP.match(/\bgrant /g)).toHaveLength(1);
    expect(UP).toMatch(/grant execute on function public\.claim_hone_studio_plan\(uuid,uuid,text,uuid,text,text\),\s?public\.use_hone_checkout_for_another_studio\(uuid,uuid,uuid\),\s?public\.hone_held_purchase\(uuid\)\s?to service_role;/);
  });
});
