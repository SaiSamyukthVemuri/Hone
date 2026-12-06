import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const ACTION = readFileSync(
  path.resolve(__dirname, "../../../app/(auth)/login/actions.ts"),
  "utf8",
);
const PAGE = readFileSync(
  path.resolve(__dirname, "../../../app/(auth)/login/page.tsx"),
  "utf8",
);

function codeOnly(src: string): string {
  return src
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
}
const ACTION_CODE = codeOnly(ACTION);
const PAGE_CODE = codeOnly(PAGE);

describe("magic-link server action: invite-gated signup", () => {
  it("looks up a pending invitation case-insensitively before the OTP call", () => {
    expect(ACTION_CODE).toMatch(
      /\.from\("pending_invitations"\)\s*\n?\s*\.select\("id"\)\s*\n?\s*\.ilike\("email", normalized\)\s*\n?\s*\.eq\("status", "pending"\)/,
    );
    const lookupIdx = ACTION_CODE.indexOf('"pending_invitations"');
    const otpIdx = ACTION_CODE.indexOf("signInWithOtp");
    expect(lookupIdx).toBeGreaterThan(-1);
    expect(otpIdx).toBeGreaterThan(lookupIdx);
  });

  it("shouldCreateUser is the invite check result, never a literal true", () => {
    expect(ACTION_CODE).toMatch(/shouldCreateUser: allowSignup,/);
    expect(ACTION_CODE).not.toMatch(/shouldCreateUser: true/);
  });

  it("an invite-lookup error fails CLOSED for signup", () => {
    expect(ACTION_CODE).toMatch(
      /const allowSignup = !inviteError && Boolean\(invite\);/,
    );
  });

  it("email is normalized (trim + lowercase) before the lookup and the OTP call", () => {
    expect(ACTION_CODE).toMatch(
      /const normalized = email\.trim\(\)\.toLowerCase\(\);/,
    );
    expect(ACTION_CODE).toMatch(/email: normalized,/);
  });

  it("the signups-not-allowed rejection collapses into generic success (no enumeration oracle)", () => {
    expect(ACTION_CODE).toMatch(
      /if \(\/signups not allowed\/i\.test\(error\.message\)\) \{\s*\n?\s*return \{ ok: true \};/,
    );
  });

  it("other OTP errors return a generic message, never error.message", () => {
    expect(ACTION_CODE).toMatch(
      /error: "Could not send the sign-in link\. Try again in a moment\.",/,
    );
    expect(ACTION_CODE).not.toMatch(/error: error\.message/);
  });

  it("does not log the email or any request body", () => {
    expect(ACTION_CODE).not.toMatch(/console\./);
  });
});

describe("login page: consent-checkbox copy is invitation confirmation, not legal acceptance", () => {
  it("the stale legal-acceptance error string is gone", () => {
    expect(PAGE_CODE).not.toMatch(/agree to the Terms of Service and Privacy Policy/i);
    expect(PAGE_CODE).not.toMatch(/Please agree to the Terms/i);
  });

  it("the un-ticked-box error is the invited-email confirmation copy, used for BOTH sign-in paths", () => {
    expect(PAGE).toMatch(
      /Confirm that you're using the email address your studio invitation was sent to\./,
    );
    const uses = PAGE_CODE.match(/CONFIRM_INVITED_EMAIL_MESSAGE/g) ?? [];
    expect(uses.length).toBeGreaterThanOrEqual(3);
  });

  it("the checkbox label frames itself as identity confirmation", () => {
    expect(PAGE).toMatch(/using the email address my studio invitation was sent/i);
    expect(PAGE).toMatch(/aria-label="I am using my invited email address"/);
  });

  it("the label still surfaces Terms/Privacy as informational links, with acceptance deferred to joining", () => {
    expect(PAGE).toMatch(/href="\/terms"/);
    expect(PAGE).toMatch(/href="\/privacy"/);
    expect(PAGE).toMatch(/confirm the current versions when you join a\s+studio/i);
  });
});

describe("login page: no direct OTP call remains", () => {
  it("the magic-link handler calls the server action", () => {
    expect(PAGE_CODE).toMatch(
      /await requestPractitionerMagicLinkAction\(email\)/,
    );
  });

  it("signInWithOtp no longer appears in the client page", () => {
    expect(PAGE_CODE).not.toMatch(/signInWithOtp/);
  });
});

describe("invited users still get in (intended invite path intact)", () => {
  it("handle_new_user provisioning moved to sign-in: 0141 supersedes 0081 to a no-op", () => {
    const trigger0141 = readFileSync(
      path.resolve(
        __dirname,
        "../../../supabase/migrations/0141_onboarding_invitation_reconciliation.sql",
      ),
      "utf8",
    );
    const fn = trigger0141.match(
      /create or replace function public\.handle_new_user\(\)[\s\S]*?\$\$;/i,
    )?.[0];
    expect(fn).toBeTruthy();
    expect(fn).not.toMatch(/insert into public\.practitioners/i);
    expect(fn).not.toMatch(/terms_accepted_at/i);
    expect(fn).toMatch(/return new;/i);
    expect(trigger0141).toMatch(/admin_accept_pending_invitation/);
  });

  it("the invite action still inserts pending status rows the gate matches on", () => {
    const team = readFileSync(
      path.resolve(
        __dirname,
        "../../../app/(app)/settings/team/actions.ts",
      ),
      "utf8",
    );
    expect(team).toMatch(/status: "pending",/);
  });
});
