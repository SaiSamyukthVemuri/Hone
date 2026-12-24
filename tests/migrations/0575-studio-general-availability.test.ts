import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { countVersion, versionsAbove } from "./helpers/migration-state";

it("0575 graduates only the three platform controls without rewriting tenant data or grants", () => {
  expect(countVersion("0575")).toBe(1);
  expect(versionsAbove("0575")).toContain("0595");
  for (const path of ["migrations/0575_studio_general_availability.sql", "rollbacks/0575_studio_general_availability.down.sql"]) {
    const sql = readFileSync("supabase/" + path, "utf8").replace(/--.*/g, "");
    expect(sql).toContain("'studio_availability_0575'");
    expect(sql).not.toContain("booking_steps_v6_enabled");
    expect(sql).toContain("'studio_taxes', 'machine_switches', 'charting_new_view_xcell'");
    expect(sql).not.toMatch(/\b(grant|revoke|delete|truncate|create policy)\b/i);
    const writes = [...sql.matchAll(/\b(?:update|insert into|alter table)\s+([\w.]+)/gi)].map(m => m[1]);
    expect(new Set(writes)).toEqual(new Set(["public.platform_rollouts", "public.admin_action_events"]));
  }
});
