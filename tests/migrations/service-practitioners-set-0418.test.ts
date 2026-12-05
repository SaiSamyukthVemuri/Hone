import { readdirSync, readFileSync, existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildCensus, stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// 0418 (HON-48 A1, Codex P2 on #1961): the owner's "who offers this service" save replaces the WHOLE set in one
// command under the studio lock, so two concurrent saves cannot interleave into a set nobody submitted.
// Source contract; behaviour and the interleaving proof are in tests/db/service-practitioners-set.db.test.ts.
// NO isRepoMax pin: 0409-0417 are reserved by open PRs, so a pin here goes red in composition.
const DOWN_PATH = "supabase/rollbacks/0418_set_service_practitioners_locked.down.sql";
function readUp(): string {
  try { return readFileSync(`supabase/migrations/${fileForVersion("0418")}`, "utf8"); } catch { return ""; }
}
const UP = readUp();
const DOWN = existsSync(DOWN_PATH) ? readFileSync(DOWN_PATH, "utf8") : "";
const FN = "set_service_practitioners_locked";
const ARGS = "uuid,uuid,uuid,uuid[]";

describe("0418 set_service_practitioners_locked", () => {
  it("is one file that opens its own transaction and arms lock_timeout inside it, up and down", () => {
    expect(countVersion("0418")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it("revokes the command from all four roles by name and grants it to service_role only", () => {
    const c = stripComments(UP);
    expect(revokedRoles(c, FN, ARGS)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, FN, ARGS)).toEqual(["service_role"]);
    expect(c).not.toMatch(BLANKET_FUNCTION_GRANT);
  });

  it("the live command takes the studio lock and asserts the owner FIRST, then checks before it writes", () => {
    const dir = "supabase/migrations";
    const census = buildCensus(readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()
      .map((name) => ({ name, sql: readFileSync(`${dir}/${name}`, "utf8") })));
    const live = [...census.functions.values()].filter((d) => d.schema === "public" && d.name === FN);
    expect(live).toHaveLength(1);
    const body = normalizeSql(live[0].body);
    const gate = body.indexOf("lock_studio_and_assert_owner(p_studio_id,p_actor_practitioner_id)");
    expect(gate).toBeGreaterThan(-1);
    for (const code of ["'invalid_service'", "'empty_selection'", "'invalid_practitioner'", "'owner_required'"]) {
      const at = body.indexOf(code);
      expect(at, code).toBeGreaterThan(gate);
      expect(at, `${code} before any write`).toBeLessThan(body.indexOf("insert into public.service_practitioners"));
    }
    expect(body.indexOf("insert into public.service_practitioners")).toBeLessThan(body.indexOf("delete from public.service_practitioners"));
    expect(live[0].file).toBe(fileForVersion("0418"));
    const header = normalizeSql(stripComments(UP)).match(/create or replace function public\.set_service_practitioners_locked\([^$]*\$\$/)?.[0] ?? "";
    expect(header).toContain("security definer");
    expect(header).toContain("set search_path = pg_catalog,pg_temp");
  });

  it("the down file drops only this command", () => {
    const c = normalizeSql(stripComments(DOWN));
    expect(c).toContain(`drop function if exists public.${FN}(uuid,uuid,uuid,uuid[]);`);
    expect(c).not.toMatch(/drop (table|policy|trigger)/);
  });
});
