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
const PAGE = read("app/admin/studios/new/page.tsx");
const MIDDLEWARE = read("lib/supabase/middleware.ts");
describe("operator-only access (reuses the existing isAdmin gate)", () => {
  it("the create action re-checks isAdmin server-side BEFORE any write", () => {
    expect(ACTION_CODE).toMatch(/if \(!user \|\| !isAdmin\(user\)\)/);
    expect(ACTION_CODE).toMatch(/throw new Error\("Not authorized\."\)/);
    const gateIdx = ACTION_CODE.indexOf("isAdmin(user)");
    const adminIdx = ACTION_CODE.indexOf("createAdminClient()");
    expect(gateIdx).toBeGreaterThan(-1);
    expect(adminIdx).toBeGreaterThan(gateIdx);
  });
  it("reuses isAdmin from @/lib/admin — no new operator allowlist is introduced", () => {
    expect(ACTION).toMatch(/from "@\/lib\/admin"/);
    expect(ACTION).not.toMatch(/HONE_OPERATOR_EMAILS|OPERATOR_EMAILS/);
  });
});
describe("the wizard uses the existing privileged commands", () => {
  it("uses the service-role admin client for the privileged inserts", () => {
    expect(ACTION).toMatch(/from "@\/lib\/supabase\/admin-server"/);
    expect(ACTION_CODE).toMatch(/createAdminClient\(\)/);
  });
  it("inserts a studio (name, owner_email, slug, timezone)", () => {
    expect(ACTION_CODE).toMatch(/\.from\("studios"\)\s*\n?\s*\.insert\(/);
    expect(ACTION_CODE).toMatch(/owner_email:/);
    expect(ACTION_CODE).toMatch(/slug:/);
    expect(ACTION_CODE).toMatch(/timezone:/);
  });
  it("invites the owner through the locked owner check-and-invite command, never a direct insert", () => {
    expect(ACTION_CODE).toMatch(/rpc\("hone_admin_invite_studio_owner", \{\s*p_studio: studio\.id,\s*p_email: input\.ownerEmail,\s*p_display_name: input\.ownerDisplayName,\s*p_second_studio: secondStudioConfirmed,\s*\}\)/);
    expect(ACTION_CODE).not.toMatch(/\.from\("pending_invitations"\)\s*\n?\s*\.(insert|upsert|update)\(/);
    const fn = INVITE_SQL.slice(INVITE_SQL.indexOf("create function public.hone_admin_invite_studio_owner"));
    const body = fn.slice(0, fn.indexOf("end $$;"));
    expect(body).toMatch(/perform public\.hone_lock_owner_signup\(v_email\);[\s\S]*insert into public\.pending_invitations\(studio_id, email, role, display_name\) values \(p_studio, p_email, 'owner', p_display_name\);/);
  });
  it("NEVER inserts a practitioners row directly (owner is provisioned at sign-in)", () => {
    expect(ACTION_CODE).not.toMatch(/\.from\("practitioners"\)/);
  });
  it("compensating-deletes the studio unless the owner was invited (no orphan)", () => {
    expect(ACTION_CODE).toMatch(/if \(inviteErr \|\| invited !== "invited"\) \{\s*return failSetup\(studio\.id,/);
    expect(ACTION_CODE).toMatch(/invited === "needs_confirmation"\) \{\s*return failSetup\(\s*studio\.id,/);
    expect(ACTION_CODE).toMatch(/\.from\("studios"\)\s*\n?\s*\.delete\(\)/);
  });
  it("records payment jurisdiction through the guarded command before inviting the owner", () => {
    const jurisdictionWrite = ACTION_CODE.indexOf('rpc("set_studio_payment_jurisdiction"');
    const inviteWrite = ACTION_CODE.indexOf('rpc("hone_admin_invite_studio_owner"');
    expect(jurisdictionWrite).toBeGreaterThan(-1);
    expect(jurisdictionWrite).toBeLessThan(inviteWrite);
    expect(ACTION_CODE).not.toMatch(/\.from\("studio_payment_jurisdictions"\)/);
    expect(ACTION_CODE).not.toMatch(/fee_cents|stripe|livemode|paymentIntents|require_card/i);
  });
});
describe("the wizard page is a safe internal surface", () => {
  it("is titled and subtitled for internal setup only, and is noindex", () => {
    expect(PAGE).toMatch(/New studio/);
    expect(PAGE).toMatch(/Create a studio and owner invitation\. Internal setup only\./);
    expect(PAGE).toMatch(/index: false/);
  });
  it("renders the required fields", () => {
    expect(PAGE).toMatch(/name="name"/);
    expect(PAGE).toMatch(/name="slug"/);
    expect(PAGE).toMatch(/name="owner_display_name"/);
    expect(PAGE).toMatch(/name="owner_email"/);
    expect(PAGE).toMatch(/name="timezone"/);
  });
  it("success state shows the booking URL and the setup checklist incl. live payments disabled", () => {
    expect(PAGE).toMatch(/\/book\/\$\{studio\.slug\}/);
    expect(PAGE).toMatch(/Next setup steps/);
    expect(PAGE).not.toMatch(/Live payments remain disabled/);
    expect(PAGE).toMatch(/Payments are not connected until the studio completes Stripe/);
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
        /if \(!isSelfServeCheckoutEnabled\(process\.env\)\) notFound\(\)/,
      );
    }
    expect(existsSync(path.join(ROOT, "app/admin/studios/new/page.tsx"))).toBe(true);
  });
});
describe("new-client admission is initialized by the DATABASE, not by the wizard", () => {
  it("names none of the three admission fields in its studio insert", () => {
    for (const field of [
      "new_client_admission_mode",
      "new_client_admission_mode_set_at",
      "new_client_admission_mode_set_by",
    ]) {
      expect(
        ACTION_CODE,
        `the wizard must inherit ${field} from the 0205 column default, not set it`,
      ).not.toContain(field);
    }
  });
  it("still inserts the studio, so the claim above is about ABSENCE not emptiness", () => {
    expect(ACTION_CODE).toMatch(/\.from\("studios"\)\s*\n?\s*\.insert\(/);
  });
});
