import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";
import { APPLY_FIRST_HEADER, orderClass } from "../../scripts/deploy-before-apply.mjs";

const up = readFileSync("supabase/migrations/0503_intake_form_versions.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0503_intake_form_versions.down.sql", "utf8");
const keysIn = (sql: string) =>
  [...sql.matchAll(/add constraint platform_rollouts_key_check check \(key in \(([^)]*)\)\)/g)].map(m => m[1]!.split(",").map(k => k.trim().replace(/^'|'$/g, "")));

describe("0503 intake form versions release contract", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0503")).toBe(true);
  });

  it("wraps both directions in a transaction with a lock timeout", () => {
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
      expect(sql.trimEnd()).toMatch(/commit;$/);
    }
  });

  it("is apply-first for the editor and names the v3 reader as a prerequisite", () => {
    expect(orderClass(up)).toBe("apply_first");
    expect(up.split("\n").slice(0, 2)).toEqual([APPLY_FIRST_HEADER, expect.stringMatching(/^-- Prerequisite: the v3 intake reader/)]);
  });

  it("adds only intake_customization to the rollout keys, and the down file restores 0435's five", () => {
    const [before] = keysIn(readFileSync("supabase/migrations/0435_machine_switches.sql", "utf8"));
    const withTaxes = ["charting_new_view_xcell", "front_desk", "split_payments", "studio_taxes", "machine_switches"];
    expect(before).toEqual(withTaxes);
    expect(keysIn(up)).toEqual([[...withTaxes, "intake_customization"]]);
    expect(keysIn(down)).toEqual([withTaxes]);
  });

  it("grants the publish command to service_role only and runs every function with an empty search path", () => {
    expect(up).toContain("revoke execute on function public.publish_studio_intake_form(uuid, uuid, integer, jsonb, text) from public, anon, authenticated;");
    expect(up).toContain("grant execute on function public.publish_studio_intake_form(uuid, uuid, integer, jsonb, text) to service_role;");
    for (const fn of ["guard_studio_intake_form_version()", "intake_form_changes_allowed(jsonb)", "pin_studio_intake_questions()"]) {
      expect(up).toContain(`revoke execute on function public.${fn} from public, anon, authenticated, service_role;`);
    }
    expect([...up.matchAll(/create (or replace )?function/g)]).toHaveLength([...up.matchAll(/set search_path = ''/g)].length);
  });

  it("refuses to roll back over owner-published versions and keeps issued intakes", () => {
    expect(down).toMatch(/action <> 'migrated_0468'[\s\S]*raise exception 'intake form versions down refused/);
    expect(down).not.toMatch(/client_intake_forms/);
  });
});
