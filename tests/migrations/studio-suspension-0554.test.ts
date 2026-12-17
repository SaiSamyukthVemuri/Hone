import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// 0554 (HON-83): reversible studio suspension. Source contract; behaviour is proved in
// tests/db/studio-suspension.db.test.ts.
// NO isRepoMax pin: 0500-0553 are held by open PRs, so a pin here goes red in composition.
const UP = readFileSync(`supabase/migrations/${fileForVersion("0554")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0554_studio_suspension.down.sql", "utf8");
const UP_CODE = stripComments(UP);
const DOWN_CODE = stripComments(DOWN);

// The live definitions 0554 replaces. The down file must restore each byte-for-byte.
const ORIGINALS: Array<{ file: string; fn: string }> = [
  { file: "0001_init.sql", fn: "is_studio_member" },
  { file: "0001_init.sql", fn: "is_studio_owner" },
  { file: "0167_session_write_commands.sql", fn: "session_actor_practitioner" },
  { file: "0178_practitioner_identity_boundary.sql", fn: "own_practitioner_in_studio" },
  { file: "0216_receptionist_membership_foundation.sql", fn: "receptionist_actor_id" },
  { file: "0363_waitlist_batch_and_replace.sql", fn: "claim_waitlist_batch_items" },
];

// Codex P1/P2 on #1963: the definer commands that resolve membership themselves, and the Google
// claim's eligibility predicate. Each live body is unchanged except one guard; the list is proved
// complete by tests/db/studio-suspension-callable-surface.db.test.ts.
const GUARDED: Array<{ file: string; fn: string }> = [
  { file: "0167_session_write_commands.sql", fn: "assert_session_studio_for_actor" },
  { file: "0166_session_block_electrolysis_commands.sql", fn: "assert_session_writable" },
  { file: "0223_machine_inventory_and_setup_readings.sql", fn: "create_block_with_initial_setup" },
  { file: "0164_clean_entry_create_commands.sql", fn: "create_laser_entry" },
  { file: "0167_session_write_commands.sql", fn: "soft_delete_session" },
  { file: "0123_soft_delete_session_area.sql", fn: "soft_delete_session_area" },
  { file: "0166_session_block_electrolysis_commands.sql", fn: "soft_delete_session_block" },
  { file: "0399_client_note_drafts.sql", fn: "discard_client_note_draft" },
  { file: "0254_perm_hon44_role_enforcement.sql", fn: "edit_client_pinned_note" },
  { file: "0408_portal_redesign_default.sql", fn: "edit_studio_portal_presentation" },
  { file: "0221_delivery_concerns_and_purposes.sql", fn: "report_delivery_concern" },
  { file: "0399_client_note_drafts.sql", fn: "save_client_note_draft" },
  { file: "0204_new_client_admission_mode.sql", fn: "set_new_client_admission_mode" },
  { file: "0266_legal_name_receptionist_access.sql", fn: "set_receptionist_legal_name_access" },
  { file: "0233_clinical_records_audit_command.sql", fn: "record_clinical_records_audit" },
  { file: "0233_clinical_records_audit_command.sql", fn: "audit_actor_is_caller" },
  { file: "0375_client_identification_photo_store.sql", fn: "client_id_photo_actor" },
  { file: "0253_member_scoped_block_authorship.sql", fn: "member_owns_scoped_timed_block" },
  { file: "0178_practitioner_identity_boundary.sql", fn: "treatment_image_actor" },
  { file: "0131_google_calendar_dual_destination.sql", fn: "calendar_connection_outbound_ready" },
  { file: "0435_machine_switches.sql", fn: "get_studio_machine_choices" },
  { file: "0435_machine_switches.sql", fn: "set_studio_machine_default" },
  { file: "0435_machine_switches.sql", fn: "set_studio_machine_model" },
];

// The LAST definition of public.<fn> in a file, with a bare `create function` read as
// `create or replace function` (0554 re-creates those two that way so the file can re-run).
function block(sql: string, fn: string): string {
  const norm = sql.replace(new RegExp(`^create function public\\.${fn}\\(`, "gm"), `create or replace function public.${fn}(`);
  const i = norm.lastIndexOf(`create or replace function public.${fn}(`);
  if (i < 0) return "";
  const tag = /as\s+(\$\w*\$)/i.exec(norm.slice(i))!;
  const close = norm.indexOf(tag[1], i + tag.index + tag[0].length);
  return norm.slice(i, norm.indexOf(";", close) + 1);
}

describe("0554 studio suspension", () => {
  it("is one file that opens its own transaction and arms lock_timeout inside it, up and down", () => {
    expect(countVersion("0554")).toBe(1);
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

  it("each guarded command keeps its live body and adds exactly one suspension guard", () => {
    for (const { file, fn } of GUARDED) {
      const original = block(readFileSync(`supabase/migrations/${file}`, "utf8"), fn);
      const guarded = block(UP, fn);
      expect(original.length, fn).toBeGreaterThan(100);
      const added = guarded.split("\n").filter((l) => !original.split("\n").includes(l));
      expect(added.length, `${fn}: lines added`).toBeGreaterThanOrEqual(1);
      expect(added.join("\n"), fn).toMatch(/public\.(assert_studio_not_suspended|studio_is_suspended)\(/);
      // plpgsql: one guard line (with its marker). sql: a marker, the guard, and the last line, which hands its `;` to the guard.
      expect(added.length, `${fn}: only the guard is added`).toBeLessThanOrEqual(3);
      const removed = original.split("\n").filter((l) => !guarded.split("\n").includes(l));
      expect(removed.every((l) => guarded.includes(l.replace(/;\s*$/, ""))), `${fn}: no original line is lost`).toBe(true);
    }
  });

  it("the shared suspension question is executable by no runtime role", () => {
    for (const fn of ["studio_is_suspended", "assert_studio_not_suspended"]) {
      expect(revokedRoles(UP_CODE, fn, "uuid")).toEqual(REQUIRED_REVOKES);
      expect(grantedRoles(UP_CODE, fn, "uuid")).toEqual([]);
    }
  });

  it("every request id is recorded, including a request that changed nothing", () => {
    const c = normalizeSql(UP_CODE);
    expect(c).toContain("outcome text not null check(outcome in('suspended','restored','already_suspended','already_active'))");
    expect(normalizeSql(block(UP, "set_studio_suspension")).match(/insert into public\.studio_lifecycle_events/g)).toHaveLength(2);
  });

  it("the down file restores every replaced definition byte-for-byte and drops what 0554 added", () => {
    for (const { file, fn } of [...ORIGINALS, ...GUARDED]) {
      const original = block(readFileSync(`supabase/migrations/${file}`, "utf8"), fn);
      expect(original.length).toBeGreaterThan(100);
      expect(block(DOWN, fn), fn).toBe(original);
    }
    const c = normalizeSql(DOWN_CODE);
    // Refuses to run while any studio is suspended: rolling back must never silently restore access.
    expect(c).toMatch(/if exists\(select 1 from public\.studios where suspended_at is not null\)then raise exception/);
    expect(c).toContain("drop function if exists public.set_studio_suspension(uuid,text,text,uuid,text,uuid);");
    expect(c).toContain("drop function if exists public.my_suspended_studios();");
    expect(c).toContain("drop function if exists public.studio_is_suspended(uuid);");
    expect(c).toContain("drop function if exists public.assert_studio_not_suspended(uuid);");
    expect(c).toContain("drop table if exists public.studio_lifecycle_events;");
    expect(c).toContain("alter table public.studios drop column if exists suspended_at;");
  });
});
