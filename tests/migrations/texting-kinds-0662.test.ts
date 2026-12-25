import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0662")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0662_texting_kinds_at_approval.down.sql", "utf8");
const C = stripComments(UP);

describe("0662 the texts an owner chose start with the approval", () => {
  it("is there once, under its expected name", () => {
    expect(fileForVersion("0662")).toBe("0662_texting_kinds_at_approval.sql");
    expect(countVersion("0662")).toBe(1);
  });
  it("opens its own transaction with lock_timeout inside it, up and down", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f.trimEnd().endsWith("commit;")).toBe(true);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });
  it.each([
    ["studio_text_choice_open", "uuid", []],
    ["studio_text_choice", "uuid", ["service_role"]],
    ["choose_studio_texts", "uuid,boolean,boolean,boolean", ["service_role"]],
    ["switch_on_chosen_texts", "", []],
  ] as const)("%s is revoked from all four roles by name and granted only to %s callers", (name, args, granted) => {
    expect(revokedRoles(C, name, args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(C, name, args)).toEqual(granted);
    expect(C).not.toMatch(BLANKET_FUNCTION_GRANT);
  });
  it("writes no switch when it is applied, and replaces no function that exists", () => {
    expect(C).not.toMatch(/create or replace|drop /);
    expect(C.match(/update public\.studios/g)).toHaveLength(1);
    expect(C.indexOf("update public.studios")).toBeGreaterThan(C.indexOf("function public.switch_on_chosen_texts()"));
  });
});
