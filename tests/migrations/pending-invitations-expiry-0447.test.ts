import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion, isRepoMax } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0447")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0447_pending_invitations_per_studio_expiry.down.sql", "utf8");
const M0141 = readFileSync(`supabase/migrations/${fileForVersion("0141")}`, "utf8");
const M0433 = readFileSync(`supabase/migrations/${fileForVersion("0433")}`, "utf8");
const M0441 = readFileSync(`supabase/migrations/${fileForVersion("0441")}`, "utf8");

const NEW_COMMANDS: Array<[string, string, string[]]> = [
  ["my_pending_invitations", "", ["authenticated"]],
  ["reconcile_my_pending_invitation", "uuid", ["authenticated"]],
  ["admin_accept_pending_invitation", "uuid,uuid", ["service_role"]],
  ["expire_pending_invitations", "uuid,text", ["service_role"]],
];

const STALE_REVOKE = "update public.pending_invitations set status = 'revoked' where status = 'pending' and created_at < now() - interval '14 days';";

const fnBody = (src: string, head: string) => {
  const i = src.indexOf(head);
  expect(i, head).toBeGreaterThan(-1);
  return src.slice(i, src.indexOf("\n$$;", i) + 4);
};

describe("0447 pending invitations per studio, with expiry", () => {
  it("is the repository max, one file, and opens its own transaction with lock_timeout, up and down", () => {
    expect(isRepoMax("0447")).toBe(true);
    expect(countVersion("0447")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it.each(NEW_COMMANDS)("revokes %s(%s) from all four roles by name and grants only its caller", (fn, args, roles) => {
    const c = stripComments(UP);
    expect(revokedRoles(c, fn, args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, fn, args)).toEqual(roles);
  });

  it("grants no blanket function execute", () => {
    expect(stripComments(UP)).not.toMatch(BLANKET_FUNCTION_GRANT);
  });

  it("the by-id overloads take the id without a default, so a legacy zero-extra-argument call resolves to one function", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain(normalizeSql("create function public.reconcile_my_pending_invitation(p_invitation_id uuid)"));
    expect(c).toContain(normalizeSql("create function public.admin_accept_pending_invitation(p_user_id uuid,p_invitation_id uuid)"));
  });

  it("swaps the per-email pending index for a per-studio one", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain(normalizeSql("drop index public.pending_invitations_email_pending_unique;"));
    expect(c).toContain(normalizeSql("create unique index pending_invitations_studio_email_pending_unique on public.pending_invitations (studio_id, lower(email)) where status = 'pending';"));
  });

  it("adds expires_at as not null with a 14-day default in one statement, so the rows still pending get apply time + 14 days", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain(normalizeSql("add column expires_at timestamptz not null default (now() + interval '14 days');"));
    expect(c).not.toMatch(/update public\.pending_invitations set expires_at/);
  });

  it("revokes every pending invitation older than 14 days, once, by a data-free rule, before expires_at is added", () => {
    const c = normalizeSql(stripComments(UP));
    const revoke = normalizeSql(STALE_REVOKE);
    expect(c.split(revoke).length - 1).toBe(1);
    expect(c.indexOf(revoke)).toBeLessThan(c.indexOf(normalizeSql("add column expires_at")));
    expect(c.indexOf(revoke)).toBeGreaterThan(c.indexOf(normalizeSql("check (status in ('pending', 'accepted', 'revoked', 'expired'))")));
    expect(c.match(/update public\.pending_invitations set status = '[a-z]+' where status = 'pending' and created_at/g)).toEqual([
      "update public.pending_invitations set status = 'revoked' where status = 'pending' and created_at",
    ]);
    const code = stripComments(UP);
    expect(code).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(code).not.toContain("@");
  });

  it("the legacy zero-argument signatures never lock or pick a row: they count the unexpired pending ids and refuse more than one", () => {
    for (const head of [
      "create or replace function public.reconcile_my_pending_invitation()",
      "create or replace function public.admin_accept_pending_invitation(p_user_id uuid)",
    ]) {
      const b = fnBody(UP, head);
      expect(b, head).not.toMatch(/into v_invite|for update/);
      expect(b, head).toContain("elsif cardinality(v_ids) > 1 then\n    return jsonb_build_object('status', 'ambiguous', 'choose_studio', false);");
    }
  });

  it("makes expired a status and final, keeping the 0441 guard otherwise unchanged", () => {
    const guard = fnBody(UP, "create or replace function public.pending_invitations_final_status_guard()");
    const original = fnBody(M0441, "create function public.pending_invitations_final_status_guard()");
    expect(guard.replace("create or replace function", "create function").replace("('accepted', 'revoked', 'expired')", "('accepted', 'revoked')")).toBe(original);
    expect(normalizeSql(stripComments(UP))).toContain(normalizeSql("check (status in ('pending', 'accepted', 'revoked', 'expired'))"));
  });

  it("every acceptance path and the signup hook ignore an expired invitation", () => {
    for (const head of [
      "create or replace function public.my_pending_invitation()",
      "create function public.my_pending_invitations()",
      "create or replace function public.reconcile_my_pending_invitation()",
      "create or replace function public.admin_accept_pending_invitation(p_user_id uuid)",
      "create or replace function public.hone_before_user_created(event jsonb)",
    ]) {
      expect(fnBody(UP, head), head).toMatch(/expires_at > now\(\)/);
    }
    for (const head of ["create function public.reconcile_my_pending_invitation(p_invitation_id uuid)", "create function public.admin_accept_pending_invitation(p_user_id uuid, p_invitation_id uuid)"]) {
      expect(fnBody(UP, head), head).toMatch(/'status', 'expired'/);
    }
  });

  it("the by-id paths match the invitation to the caller's own email under the per-email lock", () => {
    for (const head of ["create function public.reconcile_my_pending_invitation(p_invitation_id uuid)", "create function public.admin_accept_pending_invitation(p_user_id uuid, p_invitation_id uuid)"]) {
      const b = fnBody(UP, head);
      expect(b.indexOf("pg_advisory_xact_lock(hashtext('hone:invite:' || lower(v_email))::bigint)")).toBeGreaterThan(-1);
      expect(b).toContain("where id = p_invitation_id and lower(email) = lower(v_email) and status = 'pending'\n  for update;");
    }
  });

  it("the rollback revokes overdue pending rows first, refuses while an email is still pending at two studios, and restores the 0141, 0433 and 0441 bodies byte for byte", () => {
    expect(DOWN).toContain("group by lower(email) having count(*) > 1");
    for (const head of [
      "create or replace function public.my_pending_invitation()",
      "create or replace function public.reconcile_my_pending_invitation()",
      "create or replace function public.admin_accept_pending_invitation(p_user_id uuid)",
    ]) {
      expect(fnBody(DOWN, head), head).toBe(fnBody(M0141, head));
    }
    expect(fnBody(DOWN, "create or replace function public.hone_before_user_created(event jsonb)").replace("create or replace", "create")).toBe(
      fnBody(M0433, "create function public.hone_before_user_created(event jsonb)"),
    );
    expect(fnBody(DOWN, "create or replace function public.pending_invitations_final_status_guard()").replace("create or replace", "create")).toBe(
      fnBody(M0441, "create function public.pending_invitations_final_status_guard()"),
    );
    const d = normalizeSql(stripComments(DOWN));
    expect(d.indexOf(normalizeSql("create or replace function public.pending_invitations_final_status_guard()"))).toBeLessThan(d.indexOf(normalizeSql("set status = 'revoked' where status = 'expired';")));
    for (const sig of ["expire_pending_invitations(uuid,text)", "admin_accept_pending_invitation(uuid,uuid)", "reconcile_my_pending_invitation(uuid)", "my_pending_invitations()"]) {
      expect(d).toContain(normalizeSql(`drop function public.${sig};`));
    }
    expect(d).toContain(normalizeSql("create unique index pending_invitations_email_pending_unique on public.pending_invitations (lower(email)) where status = 'pending';"));
    expect(d).toContain(normalizeSql("drop column expires_at;"));
    expect(d).not.toMatch(/set status = 'pending'/);
    const overdue = normalizeSql("update public.pending_invitations set status = 'revoked' where status = 'pending' and expires_at <= now();");
    expect(d.split(overdue).length - 1).toBe(1);
    expect(d.indexOf(overdue)).toBeGreaterThan(d.indexOf(normalizeSql("set local lock_timeout")));
    expect(d.indexOf(overdue)).toBeLessThan(d.indexOf(normalizeSql("group by lower(email) having count(*) > 1")));
    expect(d.indexOf(overdue)).toBeLessThan(d.indexOf(normalizeSql("drop column expires_at;")));
  });
});
