"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { isLoginCodeEntryEnabled, LOGIN_CODE_FAILED_MESSAGE } from "@/lib/auth/sign-in-options";
import { RETURN_TO_COOKIE, returnToDestination } from "@/lib/auth/return-to";
import { resolvePostSignInDestination, sameOriginDestination } from "@/lib/auth/post-sign-in";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type MagicLinkResult = { ok: true } | { ok: false; error: string };

export async function requestPractitionerMagicLinkAction(
  email: string,
): Promise<MagicLinkResult> {
  const normalized = email.trim().toLowerCase();
  if (!EMAIL_RE.test(normalized)) {
    return { ok: false, error: "Enter a valid email address." };
  }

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
