import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0515_atomic_tax_setup_confirmation.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0515_atomic_tax_setup_confirmation.down.sql", "utf8");
const SIGNATURE = "confirm_studio_tax_setup(uuid, integer, jsonb, text, boolean)";

describe("0515 atomic tax setup confirmation", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0515")).toBe(true);
  });

  it("applies before the app and wraps both directions in a transaction with a lock timeout", () => {
    expect(up.startsWith("-- ORDER: apply this BEFORE the application change ships\n")).toBe(true);
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\nset local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("grants the command to authenticated only", () => {
    expect(up).toContain(`revoke all on function public.${SIGNATURE} from public, anon, authenticated, service_role;`);
    expect(up).toContain(`grant execute on function public.${SIGNATURE} to authenticated;`);
    expect(up.match(/grant execute/g)).toHaveLength(1);
  });

  it("checks the owner before the lock, and the version and collection under the same lock every settings writer takes", () => {
    const owner = up.indexOf("public.is_studio_owner(p_studio_id)");
    const lock = up.indexOf("pg_advisory_xact_lock(hashtextextended('studio_tax_settings:' || p_studio_id::text, 0))");
    const check = up.indexOf("is distinct from p_expected_version or current_settings.collection = 'on'");
    const firstWrite = up.indexOf("public.set_studio_tax_service_choice(");
    expect(owner).toBeGreaterThan(0);
    expect(lock).toBeGreaterThan(owner);
    expect(check).toBeGreaterThan(lock);
    expect(firstWrite).toBeGreaterThan(check);
  });

  it("rolls back every choice it wrote when a choice or the confirmation is refused", () => {
    expect(up.match(/raise exception 'Tax setup refused' using errcode = 'PTAX2'/g)).toHaveLength(2);
    expect(up).toContain("exception when sqlstate 'PTAX2' then");
    expect(up).toContain("public.confirm_studio_tax_collection(p_studio_id, p_expected_version, p_registration_number, true)");
  });

  it("changes no table and the rollback drops only the command", () => {
    expect(up).not.toMatch(/\b(create|alter|drop) table\b/i);
    expect(up).not.toMatch(/\b(insert into|update|delete from) public\./i);
    expect(down).toContain(`drop function public.${SIGNATURE};`);
    expect(down.match(/\bdrop\b/g)).toHaveLength(1);
  });
});
