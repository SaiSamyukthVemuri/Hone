import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { countVersion, isRepoMax } from "./helpers/migration-state";

it("0574 graduates only the three platform controls without rewriting tenant data or grants", () => {
  expect(countVersion("0574")).toBe(1);
  expect(isRepoMax("0574")).toBe(true);
  for (const path of ["migrations/0574_studio_general_availability.sql", "rollbacks/0574_studio_general_availability.down.sql"]) {
    const sql = readFileSync("supabase/" + path, "utf8").replace(/--.*/g, "");
    expect(sql).toContain("'studio_taxes', 'machine_switches', 'charting_new_view_xcell'");
    expect(sql).not.toMatch(/\b(grant|revoke|delete|truncate|create policy)\b/i);
    const writes = [...sql.matchAll(/\b(?:update|insert into|alter table)\s+([\w.]+)/gi)].map(m => m[1]);
    expect(new Set(writes)).toEqual(new Set(["public.platform_rollouts", "public.admin_action_events"]));
  }
});
