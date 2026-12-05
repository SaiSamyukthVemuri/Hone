import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// 0412 (HON-83): reversible studio suspension. Source contract; behaviour is proved in
// tests/db/studio-suspension.db.test.ts.
// NO isRepoMax pin: 0409-0411 are held by open PRs, so a pin here goes red in composition.
const UP = readFileSync(`supabase/migrations/${fileForVersion("0412")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0412_studio_suspension.down.sql", "utf8");
const UP_CODE = stripComments(UP);
const DOWN_CODE = stripComments(DOWN);

// The live definitions 0412 replaces. The down file must restore each byte-for-byte.
const ORIGINALS: Array<{ file: string; fn: string }> = [
  { file: "0001_init.sql", fn: "is_studio_member" },
  { file: "0001_init.sql", fn: "is_studio_owner" },
  { file: "0167_session_write_commands.sql", fn: "session_actor_practitioner" },
  { file: "0178_practitioner_identity_boundary.sql", fn: "own_practitioner_in_studio" },
  { file: "0216_receptionist_membership_foundation.sql", fn: "receptionist_actor_id" },
  { file: "0363_waitlist_batch_and_replace.sql", fn: "claim_waitlist_batch_items" },
];

function block(sql: string, fn: string): string {
  const i = sql.indexOf(`create or replace function public.${fn}(`);
  if (i < 0) return "";
  const end = sql.indexOf("\n$$;\n", i);
  return sql.slice(i, end + "\n$$;\n".length);
}

describe("0412 studio suspension", () => {
  it("is one file that opens its own transaction and arms lock_timeout inside it, up and down", () => {
    expect(countVersion("0412")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it("adds one nullable state column and an append-only event table with a required reason and a unique request id", () => {
    const c = normalizeSql(UP_CODE);
    expect(c).toContain("alter table public.studios add column if not exists suspended_at timestamptz;");
    expect(c).toContain("create table if not exists public.studio_lifecycle_events(");
    expect(c).toMatch(/reason text not null check\(char_length\(btrim\(reason\)\)between 3 and 1000\)/);
    expect(c).toContain("request_id uuid not null unique");
    expect(c).toContain("alter table public.studio_lifecycle_events enable row level security;");
    // No FK to studios: the record must outlive a future permanent deletion (same posture as admin_action_events).
    expect(c).not.toMatch(/studio_lifecycle_events\([^;]*references public\.studios/);
    expect(c).toContain("revoke all on table public.studio_lifecycle_events from public,anon,authenticated,service_role;");
    expect(c).toContain("grant select on table public.studio_lifecycle_events to service_role;");
  });

  it("set_studio_suspension is the only writer: revoked from all four roles by name, granted to service_role only", () => {
    const args = "uuid,text,text,uuid,text,uuid";
    expect(revokedRoles(UP_CODE, "set_studio_suspension", args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(UP_CODE, "set_studio_suspension", args)).toEqual(["service_role"]);
    // The state column has exactly one writer: a permit naming the studio, set only inside that command.
    expect(normalizeSql(UP_CODE)).toContain("perform set_config('hone.studio_suspension_studio_id',p_studio_id::text,true);");
    expect(normalizeSql(UP_CODE)).toMatch(/create trigger studios_suspension_guard before insert or update on public\.studios/);
  });

  it("my_suspended_studios is self-scoped and granted to authenticated only", () => {
    expect(revokedRoles(UP_CODE, "my_suspended_studios", "")).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(UP_CODE, "my_suspended_studios", "")).toEqual(["authenticated"]);
    expect(normalizeSql(block(UP, "my_suspended_studios"))).toContain("auth.uid()");
  });

  it("trigger functions are executable by no runtime role", () => {
    for (const fn of ["studios_suspension_guard", "refuse_new_rows_for_suspended_studio"]) {
      expect(revokedRoles(UP_CODE, fn, "")).toEqual(REQUIRED_REVOKES);
      expect(grantedRoles(UP_CODE, fn, "")).toEqual([]);
    }
    const c = normalizeSql(UP_CODE);
    for (const t of ["appointments", "new_client_waitlist_entries", "new_client_waitlist_invitations"]) {
      expect(c).toMatch(new RegExp(`before insert on public\\.${t} for each row execute function public\\.refuse_new_rows_for_suspended_studio\\(\\);`));
    }
    expect(UP_CODE).not.toMatch(BLANKET_FUNCTION_GRANT);
  });

  it("every replaced membership helper refuses a suspended studio, and the waitlist claim skips one", () => {
    for (const { fn } of ORIGINALS) {
      expect(normalizeSql(block(UP, fn))).toMatch(/s\.suspended_at is not null/);
    }
  });

  it("the down file restores every replaced definition byte-for-byte and drops what 0412 added", () => {
    for (const { file, fn } of ORIGINALS) {
      const original = block(readFileSync(`supabase/migrations/${file}`, "utf8"), fn);
      expect(original.length).toBeGreaterThan(100);
      expect(DOWN.split(original)).toHaveLength(2);
    }
    const c = normalizeSql(DOWN_CODE);
    // Refuses to run while any studio is suspended: rolling back must never silently restore access.
    expect(c).toMatch(/if exists\(select 1 from public\.studios where suspended_at is not null\)then raise exception/);
    expect(c).toContain("drop function if exists public.set_studio_suspension(uuid,text,text,uuid,text,uuid);");
    expect(c).toContain("drop function if exists public.my_suspended_studios();");
    expect(c).toContain("drop table if exists public.studio_lifecycle_events;");
    expect(c).toContain("alter table public.studios drop column if exists suspended_at;");
  });
});
