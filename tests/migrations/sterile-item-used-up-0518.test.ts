import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { countVersion, fileForVersion, versionsAbove } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0518_sterile_item_used_up.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0518_sterile_item_used_up.down.sql", "utf8");
const upCode = up.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const FN = "public.set_sterile_item_used_up(uuid, uuid, boolean)";

describe("0518 sterile item used up (HON-307)", () => {
  it("remains uniquely identified below the chart completion migration", () => {
    expect(countVersion("0518")).toBe(1);
    expect(fileForVersion("0518")).toBe("0518_sterile_item_used_up.sql");
    expect(versionsAbove("0518")).toContain("0558");
  });

  it("orders the apply before the application change and wraps both directions in a transaction", () => {
    expect(up).toMatch(/^-- ORDER: apply this BEFORE the application change ships/);
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
      expect(sql.trimEnd()).toMatch(/commit;$/);
    }
  });

  it("adds nullable columns only: no backfill, no update of existing rows, chart rows untouched", () => {
    expect(up).toMatch(/add column if not exists used_up_on date,/);
    expect(up).toMatch(/add column if not exists used_up_by_practitioner_id uuid;/);
    expect(up).not.toMatch(/not null default/i);
    expect(upCode).not.toMatch(/session_blocks/);
    expect(up.match(/update public\.record_keeping_sterile_items/g)).toHaveLength(2);
  });

  it("ties who marked it to a practitioner of the same studio", () => {
    expect(up).toMatch(/foreign key \(used_up_by_practitioner_id, studio_id\)\s+references public\.practitioners \(id, studio_id\)/);
  });

  it("is an authenticated-only command: revoked by name from public, anon and service_role", () => {
    for (const role of ["public", "anon", "service_role"]) {
      expect(up).toContain(`revoke execute on function ${FN} from ${role};`);
    }
    expect(up).toContain(`grant execute on function ${FN} to authenticated;`);
    expect(up).toMatch(/security definer\s+set search_path = pg_catalog, pg_temp/);
    expect(up).toMatch(/public\.is_studio_member\(p_studio_id\)/);
    expect(up).toMatch(/public\.session_actor_practitioner\(p_studio_id\)/);
  });

  it("the rollback drops exactly what the migration adds", () => {
    expect(down).toContain(`drop function if exists ${FN};`);
    for (const name of ["rk_sterile_items_used_up_by_requires_date", "rk_sterile_items_used_up_by_same_studio_fk"]) {
      expect(down).toContain(`drop constraint if exists ${name}`);
    }
    expect(down).toContain("drop column if exists used_up_by_practitioner_id");
    expect(down).toContain("drop column if exists used_up_on");
  });
});
