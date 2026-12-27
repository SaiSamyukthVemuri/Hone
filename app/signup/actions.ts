"use server";

import { cookies, headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { parseEmailCode } from "@/lib/auth/email-code";
import { RETURN_TO_COOKIE, returnToDestination } from "@/lib/auth/return-to";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import {
  acceptanceListActive,
  checkoutAllowedFor,
  isSelfServeCheckoutEnabled,
  keyIsLive,
  parsePlanKey,
} from "@/lib/subscriptions/plans";
import { SIGNUP_CHOICE_COOKIE } from "@/lib/subscriptions/plan-selection";
import { INVITE_ONLY_MESSAGE } from "@/lib/auth/invite-only-copy";
import { invitationDestination } from "@/lib/supabase/invitation-destination";
import { clearSelectedStudioId } from "@/lib/supabase/selected-studio";
import { RATE_LIMIT_MESSAGE, limitPractitionerSignInCode, limitPractitionerSignInLink } from "@/lib/rate-limit/public";
import {
  isProviderEmailLimit, reportAuthEmailNotSent, reportBotCheckNotEnforced, reportNewAccountRefused, reportProviderEmailLimit,
} from "@/lib/auth/provider-email-limit";
import { BOT_CHECK_FAILED_MESSAGE, botCheckSiteKey, isBotCheckRefusal, usableBotToken } from "@/lib/auth/bot-check";
import { supabaseEnforcesBotCheck } from "@/lib/auth/bot-check-enforced";
import { SIGN_IN_BROWSER_COOKIE, issueSignInBrowserCookie, signInBrowserId } from "@/lib/auth/sign-in-browser";

type Result = { ok: true; destination?: string } | { ok: false; error: string };
const unavailable = {
  ok: false,
  error: "Sign-in is unavailable. Please try again.",
} as const;
const notAPerson = { ok: false, error: BOT_CHECK_FAILED_MESSAGE } as const;
const inviteOnly = { ok: false, error: INVITE_ONLY_MESSAGE } as const;
// Security: with real public sales, a new address gets no code while the limiter is down.
const realPublicSales = () => isSelfServeCheckoutEnabled(process.env) && keyIsLive(process.env);
const refused = () => (acceptanceListActive(process.env) ? inviteOnly : unavailable);

export async function startOwnerSignIn(
  planInput: string,
  emailInput?: string,
  botToken?: string,
): Promise<Result> {
  const plan = parsePlanKey(planInput);
  const returning = planInput === "signin";
  if (!plan && !returning) return unavailable;
  // Security: Google needs public signup; a typed email is admitted after the limiter, never before.
  if (emailInput === undefined && !isSelfServeCheckoutEnabled(process.env)) return unavailable;
  const next = returning ? "/dashboard" : "/no-access?plan=" + plan;
  try {
    const origin = getRequiredAppOrigin();
    if (emailInput === undefined) {
      const auth = await createClient();
      const callback = new URL("/auth/callback", origin);
      if (!returning) callback.searchParams.set("next", next);
      const { data, error } = await auth.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: callback.href, skipBrowserRedirect: true },
      });
      return error || !data.url
        ? unavailable
        : { ok: true, destination: data.url };
    }
    const email = emailInput.trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      return { ok: false, error: "Enter a valid email address." };
    const jar = await cookies();
    const requestHeaders = await headers();
    const browserId = signInBrowserId(jar.get(SIGN_IN_BROWSER_COOKIE)?.value, email);
    const limit = await limitPractitionerSignInLink({ headers: requestHeaders, email, browserId, refuseWhenDown: !returning && realPublicSales() });
    if (!limit.allowed) return { ok: false, error: RATE_LIMIT_MESSAGE };
    if (!checkoutAllowedFor(process.env, email)) return refused();
    const captchaToken = usableBotToken(botToken);
    if (!returning && isSelfServeCheckoutEnabled(process.env) && (keyIsLive(process.env) || botCheckSiteKey(process.env))) {
      if (!captchaToken) return notAPerson;
      if (keyIsLive(process.env) && !(await supabaseEnforcesBotCheck())) {
        reportBotCheckNotEnforced("/signup");
        return unavailable;
      }
    }
    // Constraint: the emailed link returns to a bare /signup, the address the hosted email texts compare with.
    jar.set(SIGNUP_CHOICE_COOKIE, plan ?? "signin", {
      httpOnly: true,
      sameSite: "lax",
      secure: requestHeaders.get("x-forwarded-proto") !== "http",
      path: "/signup",
      maxAge: 60 * 60,
    });
    const auth = await createClient();
    const { error } = await auth.auth.signInWithOtp({
      email,
      options: {
        ...(captchaToken ? { captchaToken } : {}),
        shouldCreateUser: !returning,
        emailRedirectTo: origin + "/signup",
      },
    });
    if (!error) return { ok: true };
    if (isBotCheckRefusal(error)) {
      reportAuthEmailNotSent(error, "/signup");
      return notAPerson;
    }
    // Security: an unknown address or a send limit must answer like a sent code (AUD1878-02).
    if (/signups not allowed/i.test(error.message)) {
      if (!returning) reportNewAccountRefused("/signup");
      return { ok: true };
    }
    if (isProviderEmailLimit(error)) {
      reportProviderEmailLimit(error, "/signup");
      return { ok: true };
    }
    reportAuthEmailNotSent(error, "/signup");
    return unavailable;
  } catch {
    return unavailable;
  }
}

export async function confirmOwnerCode(
  planInput: string,
  emailInput: string,
  codeInput: string,
): Promise<Result> {
  const plan = parsePlanKey(planInput);
  const returning = planInput === "signin";
  if (!plan && !returning) return unavailable;
  const planned = returning ? "/dashboard" : "/no-access?plan=" + plan;
  const email = emailInput.trim().toLowerCase();
  const invalid = {
    ok: false,
    error: "That code is invalid or expired. Try again or request a new code.",
  } as const;
  const code = parseEmailCode(codeInput);
  if (code === null || !email || email.length > 254) return invalid;
  try {
    const jar = await cookies();
    const requestHeaders = await headers();
    const browserId = signInBrowserId(jar.get(SIGN_IN_BROWSER_COOKIE)?.value, email);
    const limit = await limitPractitionerSignInCode({ headers: requestHeaders, email, browserId });
    if (!limit.allowed) return invalid;
    if (!checkoutAllowedFor(process.env, email)) return refused();
    const db = await createClient();
    const { data, error } = await db.auth.verifyOtp({
      email,
      token: code,
      type: "email",
    });
    if (error || !data.user) return invalid;
    const trusted = issueSignInBrowserCookie(data.user.email ?? email, {
      secure: requestHeaders.get("x-forwarded-proto") !== "http",
    });
    if (trusted) jar.set(trusted.name, trusted.value, trusted.options);
    const remembered = await spendRememberedReturn();
    const next = returning && remembered ? remembered : planned;
    const { dest, clearSelection } = await invitationDestination(db, next, data.user.id);
    if (clearSelection) await clearSelectedStudioId();
    return { ok: true, destination: dest };
  } catch {
    return unavailable;
  }
}

async function spendRememberedReturn(): Promise<string | null> {
  try {
    const jar = await cookies();
    const key = jar.get(RETURN_TO_COOKIE)?.value;
    if (key === undefined) return null;
    jar.delete(RETURN_TO_COOKIE);
    return returnToDestination(key);
  } catch {
    return null;
  }
}
