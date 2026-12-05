// Sign-in options that a deployment can switch. Both are read from the process environment; a hosted deployment fixes them when it is built, so a
// change takes effect only after a redeploy. Pure: no I/O.

// Google sign-in is ON unless this is exactly "false". Production leaves it unset, so production is unchanged. The Synthetic Twin (hone-staging)
// sets it to "false" because its Supabase project has no Google provider, and the button would only fail there.
export const GOOGLE_SIGNIN_FLAG_ENV = "NEXT_PUBLIC_HONE_GOOGLE_SIGNIN_ENABLED";

export function isGoogleSignInEnabled(): boolean {
  return process.env.NEXT_PUBLIC_HONE_GOOGLE_SIGNIN_ENABLED !== "false";
}

// Typing a one-time sign-in code on /login is OFF unless this is exactly "true". It exists for the Synthetic Twin, whose accounts have no mailbox:
// the staging owner mints a code and the tester types it in. Off means no code form on the page AND a code action that refuses, so a crafted POST
// cannot use it. There is no separate production-host check (no such helper exists); production simply never sets this variable.
export const LOGIN_CODE_ENTRY_FLAG_ENV = "HONE_LOGIN_CODE_ENTRY_ENABLED";

export function isLoginCodeEntryEnabled(): boolean {
  return process.env[LOGIN_CODE_ENTRY_FLAG_ENV] === "true";
}

// The one message for every code failure (see verifyLoginCodeAction). Kept here because a "use server" file may export only async functions.
export const LOGIN_CODE_FAILED_MESSAGE =
  "That code did not work. Check the email address and code, or ask for a new code.";
