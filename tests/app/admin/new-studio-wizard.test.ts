import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
const ROOT = path.resolve(__dirname, "../../..");
function read(rel: string): string {
  return readFileSync(path.join(ROOT, rel), "utf8");
}
function codeOnly(src: string): string {
  return src
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
}
const ACTION = read("app/admin/studios/new/actions.ts");
const ACTION_CODE = codeOnly(ACTION);
const INVITE_SQL = read("supabase/migrations/0430_paid_signup_another_studio_and_period_end_cancel.sql");
const OFFER_SQL = read("supabase/migrations/0599_studio_agreements.sql");
const PAGE = read("app/admin/studios/new/page.tsx");
const MIDDLEWARE = read("lib/supabase/middleware.ts");
describe("creating a studio stays inside the database command", () => {
  it("the action writes no table itself, so a studio, its owner invitation and its agreement exist together or not at all", () => {
    expect(ACTION_CODE).not.toMatch(/\.from\(|\.insert\(|\.delete\(|createAdminClient/);
    expect(ACTION_CODE).toMatch(/runCommand\(operator, "create_studio_from_draft"/);
    expect(ACTION_CODE).not.toMatch(/HONE_OPERATOR_EMAILS|OPERATOR_EMAILS|fee_cents|livemode|paymentIntents/i);
  });
  it("invites through the locked owner check-and-invite command", () => {
    expect(OFFER_SQL).toMatch(/hone_admin_invite_studio_owner\(/);
    const fn = INVITE_SQL.slice(INVITE_SQL.indexOf("create function public.hone_admin_invite_studio_owner"));
    expect(fn.slice(0, fn.indexOf("end $$;"))).toMatch(/perform public\.hone_lock_owner_signup\(v_email\);/);
  });
  it("is not indexed", () => {
    expect(PAGE).toMatch(/index: false/);
  });
});
describe("PR #253 invite-only gate stays closed for non-operators", () => {
  it("middleware exempts /admin ONLY for isAdmin operators, still gating others to /no-access", () => {
    expect(MIDDLEWARE).toMatch(/from "@\/lib\/admin"/);
    expect(MIDDLEWARE).toMatch(/isAdminRoute/);
    expect(MIDDLEWARE).toMatch(/isAdminRoute && isAdmin\(user\)/);
    expect(MIDDLEWARE).toMatch(/url\.pathname = "\/no-access"/);
    expect(MIDDLEWARE).toMatch(/\.from\("practitioners"\)/);
  });
  it("introduces NO public self-serve studio-creation route", () => {
    expect(existsSync(path.join(ROOT, "app/studios"))).toBe(false);
    expect(existsSync(path.join(ROOT, "app/(auth)/signup"))).toBe(false);
    for (const f of ["page.tsx", "actions.ts", "SignupForm.tsx"]) {
      const p = path.join(ROOT, "app/signup", f);
      if (!existsSync(p)) continue;
      const s = readFileSync(p, "utf8").replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");
      expect(s, f).not.toMatch(/create_self_serve_studio|from\(["']studios["']\)|createAdminClient|handle_new_user/);
    }
    if (existsSync(path.join(ROOT, "app/signup/page.tsx"))) {
      expect(readFileSync(path.join(ROOT, "app/signup/page.tsx"), "utf8")).toMatch(
        /if \(!signupPageOpen\(process\.env\)\) notFound\(\)/,
      );
    }
    expect(existsSync(path.join(ROOT, "app/admin/studios/new/page.tsx"))).toBe(true);
  });
});
describe("new-client admission is initialized by the DATABASE, not by the wizard", () => {
  it("names none of the three admission fields where a studio is made", () => {
    expect(OFFER_SQL).toMatch(/insert into public\.studios/);
    for (const field of ["new_client_admission_mode", "new_client_admission_mode_set_at", "new_client_admission_mode_set_by"]) {
      expect(OFFER_SQL).not.toContain(field);
      expect(ACTION_CODE).not.toContain(field);
    }
  });
});
