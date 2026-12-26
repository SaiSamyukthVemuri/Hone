import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { REQUIRED_REVOKES, grantedRoles, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion, isRepoMax } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0722")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0722_own_number_needs_a_plan.down.sql", "utf8");
const V0458 = readFileSync(`supabase/migrations/${fileForVersion("0458")}`, "utf8");
const RESOLVER = "resolve_approved_studio_sms_sender";
const PLAN = "studio_own_number_plan";
const fn = (sql: string) => {
  const i = sql.indexOf(`create or replace function public.${RESOLVER}(`);
  expect(i).toBeGreaterThanOrEqual(0);
  return sql.slice(i, sql.indexOf("\n$$;", i));
};

describe("0722 a studio's own number needs a plan", () => {
  it("is one file in its own transaction, with the lock limit inside, up and down", () => {
    expect(countVersion("0722")).toBe(1);
    expect(isRepoMax("0722")).toBe(true);
    for (const f of [UP, DOWN]) expect(stripComments(f).replace(/\s+/g, " ").trim()).toMatch(/^begin; set local lock_timeout = '5s'; .* commit;$/);
  });
  it("keeps 0458's rule and adds one line to each of its two ways", () => {
    const added = fn(UP).split("\n").filter((line) => !fn(V0458).split("\n").includes(line)).map((line) => line.trim().replace(/;$/, ""));
    expect(added.filter((line) => !line.startsWith("--"))).toEqual(Array(2).fill("and public.studio_own_number_plan(p_studio_id) <> 'no_plan'"));
    const without = fn(UP).replace(/\n     -- 0722:[^\n]*\n     and public\.studio_own_number_plan\(p_studio_id\) <> 'no_plan'/g, "");
    expect(without).toBe(fn(V0458));
  });
  it("starts only from 0458's body, and the way back writes exactly that", () => {
    const body = fn(V0458).slice(fn(V0458).indexOf("$$") + 2) + "\n";
    expect(UP).toContain(`is distinct from '${createHash("md5").update(body).digest("hex")}'`);
    expect(fn(DOWN)).toBe(fn(V0458));
    expect(DOWN).toContain(`drop function if exists public.${PLAN}(uuid);`);
  });
  it("only the server may run them, up and down", () => {
    for (const [sql, name] of [[UP, RESOLVER], [UP, PLAN], [DOWN, RESOLVER]] as const) {
      expect(revokedRoles(stripComments(sql), name, "uuid")).toEqual(REQUIRED_REVOKES);
      expect(grantedRoles(stripComments(sql), name, "uuid")).toEqual(["service_role"]);
    }
  });
});
