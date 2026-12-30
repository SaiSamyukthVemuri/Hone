import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { REQUIRED_REVOKES, grantedRoles, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion, isRepoMax } from "./helpers/migration-state";

const read = (v: string) => readFileSync(`supabase/migrations/${fileForVersion(v)}`, "utf8");
const up = read("0730");
const down = readFileSync("supabase/rollbacks/0730_sms_stop_copy_origin.down.sql", "utf8");
const args = "uuid, text, timestamptz, jsonb, text[]";

describe("SMS permission facts for copies from Hone's shared sender", () => {
  it("adds a single ordered migration and keeps permission facts service-only", () => {
    expect(countVersion("0730")).toBe(1);
    expect(isRepoMax("0730")).toBe(true);
    for (const sql of [up, down].map((s) => stripComments(s))) {
      expect(sql.replace(/\s+/g, " ").trim()).toMatch(/^begin; set local lock_timeout = '5s'; .* commit;$/);
      expect(sql).toContain("set search_path = pg_catalog, pg_temp");
      expect(revokedRoles(sql, "sms_send_permission_facts", args)).toEqual(REQUIRED_REVOKES);
      expect(grantedRoles(sql, "sms_send_permission_facts", args)).toEqual(["service_role"]);
    }
  });

  it("restores the original permission reader and leaves the ledger alone", () => {
    const original = read("0426");
    const start = original.indexOf("create or replace function public.sms_send_permission_facts(");
    const end = original.indexOf("to service_role;", original.indexOf("grant execute on function public.sms_send_permission_facts("));
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    expect(down).toContain(original.slice(start, end + "to service_role;".length));
    for (const sql of [up, down]) expect(stripComments(sql)).not.toMatch(/\b(insert|update|delete|truncate)\b/i);
  });
});
