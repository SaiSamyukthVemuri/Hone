import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { fileForVersion, migrationState } from "./helpers/migration-state";

// 0535/0536 (QA-P10-01): source contract. Behaviour is proved in tests/db/signup-guards-0535-0536.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync(path, "utf8")));
const UP35 = read(`supabase/migrations/${fileForVersion("0535")}`);
const UP36 = read(`supabase/migrations/${fileForVersion("0536")}`);
const DOWN35 = read("supabase/rollbacks/0535_invitation_link_verified_ownership.down.sql");
const DOWN36 = read("supabase/rollbacks/0536_paid_signup_verified_ownership.down.sql");
const n = (sql: string) => normalizeSql(sql);
const INBOX_PROVEN = n(
  "c.authentication_method in ('otp', 'magiclink', 'oauth', 'invite', 'email/signup', 'recovery', 'email_change')",
);
const VERIFIED = n("lower(i.identity_data->>'email') = lower(u.email) and i.identity_data->>'email_verified' = 'true'");

describe("0535/0536 verified account ownership", () => {
  it("retains 0536 below the 0556 ownership hook", () => {
    const state = migrationState();
    expect(state.versions).toContain("0536");
    expect(state.repo_migration_max_number).toBeGreaterThan(536);
  });

  it("each file runs in its own transaction with a lock timeout", () => {
    for (const sql of [UP35, UP36, DOWN35, DOWN36]) {
      expect(sql.trimStart().startsWith(n("begin; set local lock_timeout = '5s';"))).toBe(true);
      expect(sql.trimEnd().endsWith(n("commit;"))).toBe(true);
    }
  });

  it("requires a confirmed email AND a verified identity for that email, and never refuses a password", () => {
    for (const sql of [UP35, UP36]) {
      expect(sql).toContain(VERIFIED);
      expect(sql).toContain(INBOX_PROVEN);
      expect(sql).not.toMatch(/'password'/);
      expect(sql).toMatch(/email_confirmed_at is not null/);
      expect(sql).not.toMatch(/encrypted_password/);
    }
  });

  it("changes only the account read, refusing to apply over an unexpected body", () => {
    expect(UP35).toContain(n("raise exception '0535: invitation authority differs from the reviewed implementations'"));
    expect(UP36).toContain(n("select email into verified_email from auth.users where id=p_user and email_confirmed_at is not null for update;"));
    expect(UP36).toContain(n("to_regprocedure('public.claim_hone_signup(uuid,text,text,text,text)')"));
    expect(UP36).toContain(n("to_regprocedure('public.claim_hone_another_studio(uuid,text,uuid,text,text,text)')"));
    for (const sql of [UP35, UP36]) expect(sql).not.toMatch(/grant |revoke /);
  });

  it("rollbacks restore the previous account read and check they undo this migration", () => {
    expect(DOWN35).toContain(n("raise exception '0535 rollback: expected 0535''s invitation authority'"));
    expect(DOWN36).toContain(n("execute replace(v_definition, v_guard, v_anchor);"));
  });
});
