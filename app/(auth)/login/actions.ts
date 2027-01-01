"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { findPendingInvitationId } from "@/lib/auth/pending-invitation-lookup";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { parseEmailCode } from "@/lib/auth/email-code";
import { isLoginCodeEntryEnabled, LOGIN_CODE_FAILED_MESSAGE } from "@/lib/auth/sign-in-options";
import { RETURN_TO_COOKIE, returnToDestination } from "@/lib/auth/return-to";
import { resolvePostSignInDestination, sameOriginDestination } from "@/lib/auth/post-sign-in";
import { RATE_LIMIT_MESSAGE, limitPractitionerSignInCode, limitPractitionerSignInLink } from "@/lib/rate-limit/public";
import { SIGN_IN_BROWSER_COOKIE, issueSignInBrowserCookie, signInBrowserId } from "@/lib/auth/sign-in-browser";
import { isProviderEmailLimit, reportAuthEmailNotSent, reportProviderEmailLimit } from "@/lib/auth/provider-email-limit";
import { BOT_CHECK_FAILED_MESSAGE, isBotCheckRefusal, usableBotToken } from "@/lib/auth/bot-check";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type MagicLinkResult = { ok: true } | { ok: false; error: string };

export async function requestPractitionerMagicLinkAction(
  email: string,
  botToken?: string,
): Promise<MagicLinkResult> {
  const normalized = email.trim().toLowerCase();
  if (!EMAIL_RE.test(normalized)) {
    return { ok: false, error: "Enter a valid email address." };
  }

  const browserId = signInBrowserId((await cookies()).get(SIGN_IN_BROWSER_COOKIE)?.value, normalized);
  const limit = await limitPractitionerSignInLink({ headers: await headers(), email: normalized, browserId });
  if (!limit.allowed) {
    return { ok: false, error: RATE_LIMIT_MESSAGE };
  }

  const invite = await findPendingInvitationId(createAdminClient(), normalized);
  const allowSignup = !invite.failed && invite.id !== null;

  const captchaToken = usableBotToken(botToken);
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithOtp({
    email: normalized,
    options: {
      ...(captchaToken ? { captchaToken } : {}),
      emailRedirectTo: `${getRequiredAppOrigin()}/auth/callback`,
      shouldCreateUser: allowSignup,
    },
  });

  if (error) {
    if (isBotCheckRefusal(error)) {
      reportAuthEmailNotSent(error, "/login");
      return { ok: false, error: BOT_CHECK_FAILED_MESSAGE };
    }
    if (/signups not allowed/i.test(error.message)) {
      return { ok: true };
    }
    // Security: a resend refusal only happens for an existing account, so it must read like an unknown address.
    if (isProviderEmailLimit(error)) {
      reportProviderEmailLimit(error, "/login");
      return { ok: true };
    }
    reportAuthEmailNotSent(error, "/login");
    return {
      ok: false,
      error: "Could not send the sign-in link. Try again in a moment.",
    };
  }
  return { ok: true };
}

export type LoginCodeResult = { ok: false; error: string };

export async function verifyLoginCodeAction(
  email: string,
  code: string,
): Promise<LoginCodeResult> {
  if (!isLoginCodeEntryEnabled()) {
    return { ok: false, error: LOGIN_CODE_FAILED_MESSAGE };
  }
  const normalized = String(email ?? "").trim().toLowerCase();
  const token = parseEmailCode(code);
  if (!EMAIL_RE.test(normalized) || token === null) {
    return { ok: false, error: LOGIN_CODE_FAILED_MESSAGE };
  }

  const cookieStore = await cookies();
  const requestHeaders = await headers();
  const browserId = signInBrowserId(cookieStore.get(SIGN_IN_BROWSER_COOKIE)?.value, normalized);
  const limit = await limitPractitionerSignInCode({ headers: requestHeaders, email: normalized, browserId });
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

  const trusted = issueSignInBrowserCookie(data.user.email ?? normalized, {
    secure: requestHeaders.get("x-forwarded-proto") !== "http",
  });
  if (trusted) cookieStore.set(trusted.name, trusted.value, trusted.options);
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
