import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0442")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0442_studio_named_taxes.down.sql", "utf8");

const COMMANDS: Array<[string, string, string[]]> = [
  ["set_studio_tax_settings", "uuid,integer,text,date", ["authenticated"]],
  ["record_studio_tax_rules", "uuid,integer,text,boolean,boolean,text,date,text,uuid,text", ["service_role"]],
  ["set_studio_tax_collection", "uuid,integer,boolean", ["authenticated"]],
  ["create_studio_tax", "uuid,text,integer,date,boolean", ["authenticated"]],
  ["end_studio_tax", "uuid,uuid,date", ["authenticated"]],
  ["withdraw_studio_tax", "uuid,uuid", ["authenticated"]],
  ["set_studio_tax_service_choice", "uuid,uuid,text,uuid,text", ["authenticated"]],
  ["studio_taxes_guard", "", []],
  ["studio_tax_settings_guard", "", []],
];

describe("0442 studio named taxes", () => {
  it("is one file that opens its own transaction and arms lock_timeout inside it, up and down", () => {
    expect(countVersion("0442")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it.each(COMMANDS)("revokes %s from all four roles by name and grants only what it needs", (fn, args, roles) => {
    const c = stripComments(UP);
    expect(revokedRoles(c, fn, args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, fn, args)).toEqual(roles);
  });

  it("grants no blanket function execute and no write on studio_taxes", () => {
    const c = normalizeSql(stripComments(UP));
    expect(stripComments(UP)).not.toMatch(BLANKET_FUNCTION_GRANT);
    expect(c).toContain("revoke all on public.studio_taxes from public,anon,authenticated,service_role;");
    expect(c).not.toMatch(/grant (insert|update|delete)[^;]*studio_tax/);
  });

  it("seeds no tax and hard-codes no rate", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c.match(/insert into public\.studio_taxes\b/g)).toHaveLength(1);
    expect(c).toMatch(/insert into public\.studio_taxes\([^)]*\)\s*values\(p_studio_id,v_label,p_rate_milli_pct,p_effective_from,actor,actor,now\(\)\)/);
    expect(c).not.toContain("'HST'");
    expect(c).not.toContain("13000");
    expect(c).toContain("alter table public.studio_tax_settings drop column tax_name,drop column rate_milli_pct,drop column pricing_mode;");
  });

  it("refuses to run over existing tax rows, and the rollback refuses once any exist", () => {
    const up = normalizeSql(stripComments(UP));
    const lock = up.indexOf("lock table public.studio_tax_settings,public.studio_tax_services in share row exclusive mode;");
    expect(lock).toBeGreaterThan(up.indexOf("set local lock_timeout"));
    expect(lock).toBeLessThan(up.indexOf("exists(select 1 from public.studio_tax_settings)"));
    expect(up).toContain("exists(select 1 from public.studio_tax_settings)or exists(select 1 from public.studio_tax_services)");
    const down = normalizeSql(stripComments(DOWN));
    expect(down).toContain("exists(select 1 from public.studio_taxes)or exists(select 1 from public.studio_tax_services)");
    expect(down).toContain("exists(select 1 from public.studio_tax_settings)");
  });

  it("drops and recreates collection_state_check by name, so the column drop does not remove it silently", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain("drop constraint studio_tax_settings_collection_state_check;");
    expect(c).toContain("add constraint studio_tax_settings_collection_state_check check(");
  });

  it("names no constraint after a column's own inline check, so the migration applies", () => {
    const c = normalizeSql(stripComments(UP));
    const named = [...c.matchAll(/constraint ([a-z_]+) check/g)].map((m) => m[1]);
    expect(new Set(named).size).toBe(named.length);
    expect(named).not.toContain("studio_tax_services_choice_check");
    expect(named).toContain("studio_tax_services_choice_shape_check");
  });

  it("the rollback restores the 0432 commands it replaced", () => {
    const c = stripComments(DOWN);
    expect(revokedRoles(c, "set_studio_tax_settings", "uuid,integer,text,date,text")).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, "set_studio_tax_settings", "uuid,integer,text,date,text")).toEqual(["authenticated"]);
    expect(revokedRoles(c, "set_studio_tax_service", "uuid,uuid,boolean")).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, "set_studio_tax_service", "uuid,uuid,boolean")).toEqual(["authenticated"]);
  });

  it("withdraw deletes only a tax that has not started in the studio's timezone, and the down file drops it", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain("create function public.withdraw_studio_tax(p_studio_id uuid,p_studio_tax_id uuid)");
    expect(c).toMatch(/at time zone [a-z_.]*timezone/);
    expect(c, "a studio without a timezone must refuse the marked delete, not let NULL through").toMatch(/and not coalesce\(/);
    expect(c, "a tax starting today can be withdrawn").toContain("v_tax.effective_from < v_today then");
    expect(normalizeSql(stripComments(DOWN))).toContain("drop function public.withdraw_studio_tax(uuid,uuid);");
  });

  it("judges an ended tax by the studio's own date in the service choice and the collection switch, never UTC's current_date", () => {
    const c = normalizeSql(stripComments(UP));
    const body = (fn: string) => { const i = c.search(new RegExp(`create (or replace )?function public\\.${fn}\\(`)); expect(i, fn).toBeGreaterThan(-1); return c.slice(i, c.indexOf("$$;", i)); };
    for (const fn of ["set_studio_tax_service_choice", "set_studio_tax_collection"]) {
      expect(body(fn), fn).not.toMatch(/effective_to\s*(<|>=)\s*current_date/);
      expect(body(fn), fn).toMatch(/at time zone st\.timezone/);
    }
  });
});
