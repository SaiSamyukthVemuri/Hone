"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { isLoginCodeEntryEnabled, LOGIN_CODE_FAILED_MESSAGE } from "@/lib/auth/sign-in-options";
import { RETURN_TO_COOKIE, returnToDestination } from "@/lib/auth/return-to";
import { resolvePostSignInDestination, sameOriginDestination } from "@/lib/auth/post-sign-in";

// PR #189 (pilot safety): Hone is invite-only during the pilot.
//
// Previously the login page called supabase.auth.signInWithOtp from
// the browser with the default shouldCreateUser=true, so ANY visitor
// who typed an email got an auth user created on link consumption,
// and the handle_new_user() trigger's no-invite fallback then created
// a brand-new studio for them. This action moves the magic-link
// request server-side and only allows auth-user creation when a
// pending invitation exists for the address:
//
//   * pending invite          -> shouldCreateUser=true. First login
//     creates the auth user; handle_new_user() matches the invite and
//     places the practitioner in the inviting studio (0007 path).
//   * no pending invite       -> shouldCreateUser=false. Existing
//     practitioners still receive their sign-in link; unknown emails
//     get nothing and no user/studio is created.
//
// The response is the same generic success either way so the login
// form is not an account-enumeration oracle. The Google OAuth button
// cannot pass shouldCreateUser and may still create an auth user on
// first OAuth login, but migration 0081 removed handle_new_user()'s
// no-invite fallback, so an uninvited OAuth user gets no studio, no
// practitioner row, and no app access (documented in docs/03).

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type MagicLinkResult = { ok: true } | { ok: false; error: string };

export async function requestPractitionerMagicLinkAction(
  email: string,
): Promise<MagicLinkResult> {
  const normalized = email.trim().toLowerCase();
  if (!EMAIL_RE.test(normalized)) {
    return { ok: false, error: "Enter a valid email address." };
  }

  // Invite lookup runs through the admin client: the requester is
  // anonymous and pending_invitations is RLS-gated to studio members.
  // ilike with no wildcards = case-insensitive equality, matching the
  // lower(email) semantics of the handle_new_user() trigger. A lookup
  // error fails CLOSED for signup (no user creation) while still
  // letting existing practitioners get their link.
  const admin = createAdminClient();
  const { data: invite, error: inviteError } = await admin
    .from("pending_invitations")
    .select("id")
    .ilike("email", normalized)
    .eq("status", "pending")
    .maybeSingle();
  const allowSignup = !inviteError && Boolean(invite);

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithOtp({
    email: normalized,
    options: {
      emailRedirectTo: `${getRequiredAppOrigin()}/auth/callback`,
      shouldCreateUser: allowSignup,
    },
  });

  if (error) {
    // "Signups not allowed for otp" is Supabase telling us the email
    // has no account and creation was disabled: exactly the uninvited
    // case. Collapse it into the generic success so the form does not
    // reveal which emails have accounts. Other errors (rate limit,
    // config) return a generic retry message without error details.
    if (/signups not allowed/i.test(error.message)) {
      return { ok: true };
    }
    return {
      ok: false,
      error: "Could not send the sign-in link. Try again in a moment.",
    };
  }
  return { ok: true };
}

// Sign in with a one-time code instead of the emailed link (lib/auth/sign-in-options.ts: off unless HONE_LOGIN_CODE_ENTRY_ENABLED is "true").
//
//   * It never creates a user: verifyOtp only accepts a code that was already issued for that address, and codes are issued only by the
//     invite-gated request above or by the staging owner for an existing account.
//   * Every failure (flag off, malformed input, wrong or expired code, Supabase rate limit) returns the same fixed message, so the form says
//     nothing about which addresses have accounts. Supabase's own OTP rate limits apply; nothing is logged.
//   * On success the session cookies are set by the @supabase/ssr server client, and the person lands exactly where the link callback would
//     send them (lib/auth/post-sign-in.ts).
export type LoginCodeResult = { ok: false; error: string };

const CODE_RE = /^\d{6,10}$/;

export async function verifyLoginCodeAction(
  email: string,
  code: string,
): Promise<LoginCodeResult> {
  if (!isLoginCodeEntryEnabled()) {
    return { ok: false, error: LOGIN_CODE_FAILED_MESSAGE };
  }
  const normalized = String(email ?? "").trim().toLowerCase();
  const token = String(code ?? "").replace(/\s+/g, "");
  if (!EMAIL_RE.test(normalized) || !CODE_RE.test(token)) {
    return { ok: false, error: LOGIN_CODE_FAILED_MESSAGE };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.verifyOtp({
    email: normalized,
    token,
    type: "email",
  });
  if (error || !data.user) {
    return { ok: false, error: LOGIN_CODE_FAILED_MESSAGE };
  }

  // The same inputs the link callback uses, minus `next`: the login page carries none, so only the HON-7 return-to key can ask for a page.
  const cookieStore = await cookies();
  const storedKey = cookieStore.get(RETURN_TO_COOKIE)?.value;
  const returnKey = storedKey !== undefined && returnToDestination(storedKey) !== null ? storedKey : null;
  const next = returnToDestination(returnKey) ?? "/dashboard";
  const { dest, clearSelection } = await resolvePostSignInDestination(
    supabase,
    data.user.id,
    { next, explicitNext: null, returnKey },
  );
  // The key is single-use, as in the callback.
  if (storedKey !== undefined) cookieStore.delete(RETURN_TO_COOKIE);
  if (clearSelection) cookieStore.delete("hone_selected_studio");

  const base = "http://hone.invalid";
  const target = sameOriginDestination(dest, base);
  redirect(`${target.pathname}${target.search}${target.hash}`);
}
