import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion, isRepoMax } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0660")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0660_studio_texting_limits.down.sql", "utf8");
const C = stripComments(UP);

describe("0660 what texting costs, and the limits that stop it", () => {
  it("is the newest migration, under its expected name, once", () => {
    expect(isRepoMax("0660")).toBe(true);
    expect(fileForVersion("0660")).toBe("0660_studio_texting_limits.sql");
    expect(countVersion("0660")).toBe(1);
  });
  it("opens its own transaction with lock_timeout inside it, up and down", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f.trimEnd().endsWith("commit;")).toBe(true);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });
  it.each([
    ["texting_limit_state", "text,integer", ["service_role"]],
    ["reserve_studio_texts", "text,integer", ["service_role"]],
    ["texting_cost_reads_due", "integer", ["service_role"]],
    ["save_studio_texting_costs", "text,date,date,numeric,numeric,numeric,numeric", ["service_role"]],
    ["texting_cost_overview", "date", ["service_role"]],
    ["texting_month_estimates", "date", []],
  ] as const)("%s is revoked from all four roles by name and granted only to %s callers", (name, args, granted) => {
    expect(revokedRoles(C, name, args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(C, name, args)).toEqual(granted);
    expect(C).not.toMatch(BLANKET_FUNCTION_GRANT);
  });
  it("changes no table, function or trigger that exists", () => {
    expect(C).not.toMatch(/alter table public\.(?!texting_limit_settings|studio_texting_days|studio_texting_costs)/);
    expect(C).not.toMatch(/create trigger|drop /);
  });
  it("gives the application no command that changes a limit", () => {
    expect(C).not.toMatch(/update public\.texting_limit_settings/);
  });
});
