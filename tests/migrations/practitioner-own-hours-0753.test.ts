import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { REQUIRED_REVOKES, grantedRoles, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

const read = (v: string) => readFileSync(`supabase/migrations/${fileForVersion(v)}`, "utf8");
const up = read("0753");
const down = readFileSync("supabase/rollbacks/0753_practitioner_own_hours.down.sql", "utf8");
const COMMANDS: Record<string, string> = {
  upsert_availability_day_locked: "uuid, uuid, uuid, integer, boolean, time, time",
  delete_availability_day_locked: "uuid, uuid, uuid, integer",
  upsert_availability_override_locked: "uuid, uuid, uuid, date, boolean, time, time, text",
  delete_availability_override_locked: "uuid, uuid, uuid, uuid, date",
};
const body = (sql: string, name: string) => {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  expect(start, name).toBeGreaterThan(0);
  return sql.slice(start, sql.indexOf("\n$$;\n", start));
};

describe("0753 practitioner own hours", () => {
  it("is one ordered transaction each way, and every function stays service-only", () => {
    expect(countVersion("0753")).toBe(1);
    expect(up.split("\n")[0]).toBe("-- ORDER: apply this BEFORE the application change ships");
    for (const sql of [up, down]) {
      expect(stripComments(sql).replace(/\s+/g, " ").trim()).toMatch(/^begin; set local lock_timeout = '5s'; .* commit;$/);
      for (const [name, args] of Object.entries(COMMANDS)) {
        expect(revokedRoles(sql, name, args), name).toEqual(REQUIRED_REVOKES);
        expect(grantedRoles(sql, name, args), name).toEqual(["service_role"]);
      }
    }
    const gate = ["lock_studio_and_assert_schedule_editor", "uuid, uuid, uuid"] as const;
    expect(revokedRoles(up, ...gate)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(up, ...gate)).toEqual(["service_role"]);
  });

  it("changes only the first check of each 0150 command, and the down file restores 0150 exactly", () => {
    const original = read("0150");
    for (const name of Object.keys(COMMANDS)) {
      expect(body(down, name)).toBe(body(original, name));
      expect(body(up, name).replace(/lock_studio_and_assert_schedule_editor\((p_studio_id, p_actor_practitioner_id), .*\);/, "lock_studio_and_assert_owner($1);"))
        .toBe(body(original, name));
    }
  });
});
