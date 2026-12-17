import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0520_studio_default_machine_unit.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0520_studio_default_machine_unit.down.sql", "utf8");

describe("0520 studio default physical machine (HELD)", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0520")).toBe(true);
  });

  it("wraps both directions in a transaction with a lock timeout", () => {
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("is HELD and ordered apply-first", () => {
    expect(up.split("\n")[0]).toMatch(/^-- ORDER: apply this BEFORE the application change ships\./);
    expect(up).toContain("HELD: not approved for any hosted apply");
  });

  it("names a unit of the same studio only, one per studio", () => {
    expect(up).toContain("add constraint studio_machines_studio_id_uniq unique (studio_id, id);");
    expect(up).toMatch(/studio_id\s+uuid primary key references public\.studios \(id\) on delete cascade/);
    expect(up).toMatch(/foreign key \(studio_id, studio_machine_id\)\s+references public\.studio_machines \(studio_id, id\)/);
  });

  it("has no direct table access, and the commands are signed-in only with the owner checked inside", () => {
    expect(up).toContain("revoke all on public.studio_default_machine from public, anon, authenticated, service_role;");
    expect(up).toContain("alter table public.studio_default_machine force row level security;");
    for (const fn of ["set_studio_default_machine(uuid, uuid)", "clear_studio_default_machine(uuid)", "get_studio_default_machine()"]) {
      for (const role of ["public", "anon", "service_role"]) expect(up).toContain(`revoke execute on function public.${fn} from ${role};`);
      expect(up).toContain(`grant execute on function public.${fn} to authenticated;`);
    }
    for (const role of ["public", "anon", "authenticated", "service_role"]) {
      expect(up).toContain(`revoke execute on function public.studio_machines_clear_default_on_retire() from ${role};`);
    }
    expect(up.match(/pr\.user_id = v_uid and pr\.active and pr\.role = 'owner'/g)).toHaveLength(2);
  });

  it("only a live, registered unit can be set, locked before the default row", () => {
    const set = up.slice(up.indexOf("function public.set_studio_default_machine"), up.indexOf("function public.clear_studio_default_machine"));
    const unit = set.indexOf("m.retired_at is null and not m.is_unspecified\n     for share;");
    expect(unit).toBeGreaterThan(0);
    expect(unit).toBeLessThan(set.indexOf("from public.studio_default_machine d where d.studio_id = p_studio for update"));
  });

  it("retiring the unit clears it, and the down file removes everything it added", () => {
    expect(up).toContain("after update of retired_at on public.studio_machines");
    expect(up).toContain("delete from public.studio_default_machine d where d.studio_id = new.studio_id and d.studio_machine_id = new.id;");
    for (const s of ["drop table if exists public.studio_default_machine;", "drop constraint if exists studio_machines_studio_id_uniq;", "drop trigger if exists studio_machines_clear_default_on_retire"]) {
      expect(down).toContain(s);
    }
  });
});
