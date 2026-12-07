"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { findPendingInvitationId } from "@/lib/auth/pending-invitation-lookup";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { isLoginCodeEntryEnabled, LOGIN_CODE_FAILED_MESSAGE } from "@/lib/auth/sign-in-options";
import { RETURN_TO_COOKIE, returnToDestination } from "@/lib/auth/return-to";
import { resolvePostSignInDestination, sameOriginDestination } from "@/lib/auth/post-sign-in";
import { RATE_LIMIT_MESSAGE, limitPractitionerSignInCode, limitPractitionerSignInLink } from "@/lib/rate-limit/public";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type MagicLinkResult = { ok: true } | { ok: false; error: string };

export async function requestPractitionerMagicLinkAction(
  email: string,
): Promise<MagicLinkResult> {
  const normalized = email.trim().toLowerCase();
  if (!EMAIL_RE.test(normalized)) {
    return { ok: false, error: "Enter a valid email address." };
  }

  const limit = await limitPractitionerSignInLink({ headers: await headers(), email: normalized });
  if (!limit.allowed) {
    return { ok: false, error: RATE_LIMIT_MESSAGE };
  }

  const invite = await findPendingInvitationId(createAdminClient(), normalized);
  const allowSignup = !invite.failed && invite.id !== null;

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithOtp({
    email: normalized,
    options: {
      emailRedirectTo: `${getRequiredAppOrigin()}/auth/callback`,
      shouldCreateUser: allowSignup,
    },
  });

  if (error) {
    // Security: a resend refusal only happens for an existing account, so it must read like an unknown address.
    if (/signups not allowed/i.test(error.message) || isProviderRateLimit(error)) {
      return { ok: true };
    }
    return {
      ok: false,
      error: "Could not send the sign-in link. Try again in a moment.",
    };
  }
  return { ok: true };
}

function isProviderRateLimit(error: { message: string; status?: number; code?: string }): boolean {
  return error.status === 429 || /rate_limit/i.test(error.code ?? "") || /rate limit|only request this after/i.test(error.message);
}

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

  const limit = await limitPractitionerSignInCode({ headers: await headers(), email: normalized });
  if (!limit.allowed) {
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

  const cookieStore = await cookies();
  const storedKey = cookieStore.get(RETURN_TO_COOKIE)?.value;
  const returnKey = storedKey !== undefined && returnToDestination(storedKey) !== null ? storedKey : null;
  const next = returnToDestination(returnKey) ?? "/dashboard";
  const { dest, clearSelection } = await resolvePostSignInDestination(
    supabase,
    data.user.id,
    { next, explicitNext: null, returnKey },
  );
  if (storedKey !== undefined) cookieStore.delete(RETURN_TO_COOKIE);
  if (clearSelection) cookieStore.delete("hone_selected_studio");

  const base = "http://hone.invalid";
  const target = sameOriginDestination(dest, base);
  redirect(`${target.pathname}${target.search}${target.hash}`);
}
