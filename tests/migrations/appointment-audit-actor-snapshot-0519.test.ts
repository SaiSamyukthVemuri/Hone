import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { countVersion, fileForVersion } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0519_appointment_audit_actor_snapshot.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0519_appointment_audit_actor_snapshot.down.sql", "utf8");

describe("0519 appointment audit actor snapshot (HON-306)", () => {
  it("is the only 0519 migration and orders its apply before the application", () => {
    expect(countVersion("0519")).toBe(1);
    expect(fileForVersion("0519")).toBe("0519_appointment_audit_actor_snapshot.sql");
    expect(up.startsWith("-- ORDER: apply this BEFORE the application change ships\n")).toBe(true);
  });

  it("wraps both directions in a transaction with an armed lock timeout", () => {
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("adds nullable columns and writes no rows", () => {
    expect(up).toMatch(/add column if not exists actor_display_name text,\s+add column if not exists actor_role\s+text;/);
    expect(up).not.toMatch(/add column[^,;]*not null/i);
    expect(up).not.toMatch(/^\s*(update|insert into|delete from)\s+public\./im);
  });

  it("keeps the stored name out of authenticated's direct read", () => {
    expect(up).toMatch(/revoke select on table public\.appointment_audit from authenticated;/);
    const grant = up.match(/grant select \(([^)]*)\) on table public\.appointment_audit to authenticated;/);
    expect(grant).not.toBeNull();
    const cols = grant![1].split(",").map((c) => c.trim());
    expect(cols).toContain("actor_role");
    expect(cols).not.toContain("actor_display_name");
    expect(cols).toEqual(expect.arrayContaining([
      "id", "appointment_id", "actor_type", "actor_id", "action", "details", "created_at",
      "studio_id", "actor_practitioner_id", "actor_receptionist_id",
    ]));
  });

  it("grants the name reader to authenticated only", () => {
    for (const role of ["public", "anon", "service_role"]) {
      expect(up).toContain(`revoke execute on function public.appointment_audit_actor_names(uuid, uuid[]) from ${role};`);
    }
    expect(up).toContain("grant execute on function public.appointment_audit_actor_names(uuid, uuid[]) to authenticated;");
    expect(up).toMatch(/aa\.actor_type = 'receptionist' and v_owner/);
  });

  it("rolls back to the earlier read and drops what it added", () => {
    expect(down).toMatch(/drop function if exists public\.appointment_audit_actor_names\(uuid, uuid\[\]\);/);
    expect(down).toMatch(/grant select on table public\.appointment_audit to authenticated;/);
    expect(down).toMatch(/drop column if exists actor_display_name,\s+drop column if exists actor_role;/);
    expect(down).not.toMatch(/actor_display_name :=|actor_role :=/);
  });
});
