export const GOOGLE_SIGNIN_FLAG_ENV = "NEXT_PUBLIC_HONE_GOOGLE_SIGNIN_ENABLED";

export function isGoogleSignInEnabled(): boolean {
  return process.env.NEXT_PUBLIC_HONE_GOOGLE_SIGNIN_ENABLED !== "false";
}

export const LOGIN_CODE_ENTRY_FLAG_ENV = "HONE_LOGIN_CODE_ENTRY_ENABLED";

export function isLoginCodeEntryEnabled(): boolean {
  return process.env[LOGIN_CODE_ENTRY_FLAG_ENV] === "true";
}

export const LOGIN_CODE_FAILED_MESSAGE =
  "That code did not work. Check the email address and code, or ask for a new code.";
