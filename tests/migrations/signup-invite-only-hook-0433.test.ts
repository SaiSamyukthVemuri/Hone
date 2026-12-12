import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// 0433: the before-user-created hook function. Behaviour is proved in tests/db/signup-invite-only-hook.db.test.ts.
const UP = readFileSync(`supabase/migrations/${fileForVersion("0433")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0433_signup_invite_only_hook.down.sql", "utf8");

describe("0433 signup invite-only hook", () => {
  it("is one file that opens its own transaction and arms lock_timeout inside it, up and down", () => {
    expect(countVersion("0433")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it("revokes the hook from all four roles by name and grants it to the auth service only", () => {
    const c = stripComments(UP);
    expect(revokedRoles(c, "hone_before_user_created", "jsonb")).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, "hone_before_user_created", "jsonb")).toEqual(["supabase_auth_admin"]);
    expect(c).not.toMatch(BLANKET_FUNCTION_GRANT);
    expect(normalizeSql(c)).toContain("revoke all on public.auth_signup_policy from public,anon,authenticated,service_role;");
    expect(revokedRoles(c, "auth_signup_policy_audit", "")).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, "auth_signup_policy_audit", "")).toEqual([]);
  });

  it("matches the invitation by exact lower-cased address, never a pattern", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain("where lower(i.email)= v_email and i.status = 'pending'");
    expect(c).not.toMatch(/\bi?like\b/);
  });

  it("does not enable itself: the hook is wired only in the hosted Auth settings", () => {
    expect(readFileSync("supabase/config.toml", "utf8")).toMatch(/^# \[auth\.hook\.before_user_created\]$/m);
  });
});
