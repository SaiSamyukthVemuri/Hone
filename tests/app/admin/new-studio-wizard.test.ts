import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

// PR #254: internal New Studio Wizard. Source-pins the operator-only access,
// the two service-role writes (studios + owner pending_invitation), and the
// invariants that must not regress: NO direct practitioner insert, NO
// Stripe calls, and the PR #253 invite-only gate stays closed for
// non-operators. End-to-end behaviour is proven by
// tests/db/new-studio-wizard.db.test.ts and e2e/new-studio-wizard.spec.ts.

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
const LAYOUT = read("app/admin/layout.tsx");
const MIDDLEWARE = read("lib/supabase/middleware.ts");

describe("operator-only access (reuses the existing isAdmin gate)", () => {
  it("the admin layout guards every /admin route (so the wizard inherits it)", () => {
    expect(LAYOUT).toMatch(/if \(!user\) redirect\("\/login"\);/);
    expect(LAYOUT).toMatch(/if \(!isAdmin\(user\.email\)\) redirect\("\/dashboard"\);/);
  });

  it("the create action re-checks isAdmin server-side BEFORE any write", () => {
    expect(ACTION_CODE).toMatch(/if \(!user \|\| !isAdmin\(user\.email\)\)/);
    expect(ACTION_CODE).toMatch(/throw new Error\("Not authorized\."\)/);
    // The isAdmin check must come before the service-role client is created.
    const gateIdx = ACTION_CODE.indexOf("isAdmin(user.email)");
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

  // Codex P2 4818364629: the owner invitation is made by ONE command under the owner lock paid provisioning holds, which
  // re-checks what the email owns or is buying; the action never inserts the invitation itself.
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
    // PR B: accurate onboarding copy — payments are per-studio, not
    // globally disabled.
    expect(PAGE).not.toMatch(/Live payments remain disabled/);
    expect(PAGE).toMatch(/Payments are not connected until the studio completes Stripe/);
  });
});

describe("PR #253 invite-only gate stays closed for non-operators", () => {
  it("middleware exempts /admin ONLY for isAdmin operators, still gating others to /no-access", () => {
    expect(MIDDLEWARE).toMatch(/from "@\/lib\/admin"/);
    expect(MIDDLEWARE).toMatch(/isAdminRoute/);
    expect(MIDDLEWARE).toMatch(/isAdminRoute && isAdmin\(user\.email\)/);
    // The no-studio -> /no-access redirect is still present for everyone else.
    expect(MIDDLEWARE).toMatch(/url\.pathname = "\/no-access"/);
    expect(MIDDLEWARE).toMatch(/\.from\("practitioners"\)/);
  });

  it("introduces NO public self-serve studio-creation route", () => {
    // The wizard lives ONLY under app/admin (operator-gated). No public route.
    expect(existsSync(path.join(ROOT, "app/studios"))).toBe(false);
    expect(existsSync(path.join(ROOT, "app/(auth)/signup"))).toBe(false);
    // HON-70 (Sam, 1 Nov, Extension 1): self-service ACCOUNT creation is now a
    // decided product path, so app/signup may exist, but ONLY as the flag-gated
    // account step. It must 404 unless the flag is on and must contain no
    // studio-creation or admin-client code. Self-serve STUDIO creation stays
    // behind a verified payment (a later milestone), never in a public route.
    for (const f of ["page.tsx", "actions.ts", "SignupForm.tsx"]) {
      const p = path.join(ROOT, "app/signup", f);
      if (!existsSync(p)) continue;
      const s = readFileSync(p, "utf8").replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");
      // Tripwire only: it pins spellings. The real boundary is the database (see tests/db/invite-only-posture.db.test.ts); extend THAT, not this regex, when a studio-creating function is added (Insurance U-4).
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

// ===========================================================================
// 0205 -- THE WIZARD INHERITS THE DATABASE DEFAULT AND IMPLEMENTS NOTHING.
//
// A new studio must begin at new-client admission = OPEN with its authority
// already initialized. 0205 does that with a column default on
// `studios.new_client_admission_mode_set_at`, deliberately at the DATABASE
// layer rather than here, so that every future creation path -- a second admin
// surface, a self-serve signup, a restore, a test fixture -- inherits the same
// semantics without re-implementing them.
//
// THIS BLOCK IS THE "DO NOT DUPLICATE IT" HALF. A second application-only
// implementation would be the bug class the default exists to remove: two
// writers of the same invariant, drifting apart, with the database no longer the
// authority on what a new studio is. The wizard must therefore name NONE of the
// three admission fields.
//
// The default's actual effect on an insert is proved against a real database in
// tests/db/new-studio-admission-default.db.test.ts; nothing here can prove it,
// because an absence in source is not a value in a row.
// ===========================================================================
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

  it("does not call the admission command either", () => {
    // Calling `set_new_client_admission_mode` at creation would also be a second
    // implementation -- and it could not work: the command resolves an ACTIVE
    // OWNER practitioner from auth.uid(), and no owner practitioner exists yet
    // (the test above pins that the wizard never inserts one; the membership is
    // created or reconciled later, at authenticated sign-in or explicit
    // invitation acceptance, through 0141's reconciliation path - NOT by
    // handle_new_user, which 0141 made a NO-OP).
    expect(ACTION_CODE).not.toContain("set_new_client_admission_mode");
  });

  it("still inserts the studio, so the claim above is about ABSENCE not emptiness", () => {
    // Non-vacuity. If the insert were ever removed or renamed, every "does not
    // contain" assertion above would pass for the wrong reason.
    expect(ACTION_CODE).toMatch(/\.from\("studios"\)\s*\n?\s*\.insert\(/);
  });
});
