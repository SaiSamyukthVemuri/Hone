import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// 0437 (AUD1878-06/07). Behaviour: tests/db/paid-signup-team-invitations-0437.db.test.ts. This pins the shape: 0424 and
// 0430 are sealed, so 0437 re-states three of their functions, and the ONLY change allowed is the invited_by condition.
const UP = readFileSync(`supabase/migrations/${fileForVersion("0437")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0437_paid_signup_team_invitations_and_page_review.down.sql", "utf8");
const file = (prefix: string) => readFileSync(`supabase/migrations/${readdirSync("supabase/migrations").find((f) => f.startsWith(prefix))}`, "utf8");
const M0424 = file("0424_");
const M0430 = file("0430_");

function fn(src: string, start: string): string {
  const i = src.indexOf(start);
  if (i < 0) throw new Error(`${start} not found`);
  return src.slice(i, src.indexOf("$$;", i) + 3);
}

// [name, start, sealed source, [sealed text, 0437 text] pairs]: the ONLY differences 0437 may make.
const REDEFINED: Array<[string, string, string, Array<[string, string]>]> = [
  ["hone_paid_attempt_candidates", "create function public.hone_paid_attempt_candidates(", M0424, [[" and i.role = 'owner'", " and i.role = 'owner' and i.operator_origin"]]],
  ["claim_hone_signup", "create or replace function public.claim_hone_signup(", M0430, [["and status='pending')", "and status='pending'\n               and operator_origin)"]]],
  ["apply_hone_billing_invoice", "create or replace function public.apply_hone_billing_invoice(", M0430, [["i.status='pending') then", "i.status='pending'\n                  and i.operator_origin) then"]]],
  [
    "hone_admin_invite_studio_owner",
    "create function public.hone_admin_invite_studio_owner(",
    M0430,
    [["(studio_id, email, role, display_name) values (p_studio, p_email, 'owner', p_display_name)", "(studio_id, email, role, display_name, operator_origin) values (p_studio, p_email, 'owner', p_display_name, true)"]],
  ],
];

describe("0437 paid signup: team invitations and booking page review", () => {
  it("is one file that opens its own transaction and arms lock_timeout inside it, up and down", () => {
    expect(countVersion("0437")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it.each(REDEFINED)("re-states %s exactly as sealed, with only the operator_origin change", (_name, start, sealed, subs) => {
    let expected = fn(sealed, start).replace(/^create function/, "create or replace function");
    for (const [from, to] of subs) {
      expect(expected.split(from).length - 1, from).toBe(1);
      expected = expected.replace(from, to);
    }
    expect(fn(UP, start.replace(/^create function/, "create or replace function"))).toBe(expected);
  });

  it("only the service role and definer functions may set operator_origin; any other insert or update leaves it false, and a service_role owner insert with no inviter is the operator's", () => {
    const body = fn(UP, "create function public.hone_pending_invitation_origin_guard(");
    expect(body).not.toMatch(/security definer/);
    expect(body).toContain(
      "if current_user not in ('service_role', 'postgres') then\n    new.operator_origin := false;\n" +
        "  elsif tg_op = 'INSERT' and current_user = 'service_role' and new.role = 'owner' and new.invited_by is null then\n" +
        "    new.operator_origin := true;\n  end if;",
    );
    expect(body).not.toContain("old.operator_origin");
    expect(UP).toContain("before insert or update on public.pending_invitations");
    expect(UP).toContain(
      "update public.pending_invitations set operator_origin = true where invited_by is null and status = 'pending';",
    );
    const withoutBackfill = stripComments(UP).replace(
      "update public.pending_invitations set operator_origin = true where invited_by is null and status = 'pending';",
      "",
    );
    // Besides the backfill, invited_by is read in one place only: the guard's rule for main's admin insert (service_role,
    // owner, no inviter). No restated function decides anything by it.
    expect(withoutBackfill.split(/invited_by is (?:not )?null/).length - 1).toBe(1);
    expect(withoutBackfill).toContain("current_user = 'service_role' and new.role = 'owner' and new.invited_by is null");
  });

  it("the rollback restores all four sealed definitions verbatim", () => {
    expect(REDEFINED.map(([name]) => name)).toEqual([
      "hone_paid_attempt_candidates",
      "claim_hone_signup",
      "apply_hone_billing_invoice",
      "hone_admin_invite_studio_owner",
    ]);
    for (const [, start, sealed] of REDEFINED) {
      const original = fn(sealed, start).replace(/^create function/, "create or replace function");
      expect(DOWN).toContain(original);
    }
  });

  it.each([
    ["hone_pending_invitation_origin_guard", ""],
    ["hone_revoke_team_invitations_on_purchase", ""],
    ["hone_owe_booking_page_review", ""],
  ])("revokes the new trigger function %s from all four roles by name and grants it to nobody", (name, args) => {
    const c = stripComments(UP);
    expect(revokedRoles(c, name, args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, name, args)).toEqual([]);
    expect(c).not.toMatch(BLANKET_FUNCTION_GRANT);
  });

  it("the review table is service-role only: no write grant to anon or authenticated, no insert for anyone", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain("revoke all on public.studio_booking_page_reviews from public,anon,authenticated,service_role;");
    expect(c).toContain("grant select,update(reviewed_at,reviewed_by)on public.studio_booking_page_reviews to service_role;");
    expect(c).not.toMatch(/grant[^;]*studio_booking_page_reviews to [^;]*(anon|authenticated)/);
  });
});
