import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import { safeLog } from "@/lib/logging/safe-log";

export const SIGN_IN_BROWSER_COOKIE = "hone_signin_browser";
export const SIGN_IN_BROWSER_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

const VERSION = "v1";
const KEY_LABEL = "hone:practitioner-sign-in-browser:v1";

export type SignInBrowserCookie = {
  name: string;
  value: string;
  options: { httpOnly: true; sameSite: "lax"; secure: boolean; path: "/"; maxAge: number };
};

export const SIGN_IN_BROWSER_SECRET_ENV = "SIGNIN_BROWSER_COOKIE_SECRET";
export const SIGN_IN_BROWSER_SECRET_UNUSABLE_EVENT = "signin_browser_cookie_secret_unusable";
const MIN_SECRET_BYTES = 32;

let warnedUnusableSecret = false;

export function resetSignInBrowserSecretWarning(): void {
  warnedUnusableSecret = false;
}

type UnusableSecretReason = "missing" | "too_short" | "same_as_appointment_secret";

function unusableSecretReason(secret: string | undefined): UnusableSecretReason | null {
  if (!secret) return "missing";
  if (Buffer.byteLength(secret, "utf8") < MIN_SECRET_BYTES) return "too_short";
  const appointment = process.env.APPOINTMENT_SIGNING_SECRET;
  if (appointment && secret.trim() === appointment.trim()) return "same_as_appointment_secret";
  return null;
}

// Security: an unusable secret signs and honours no cookie, so every browser falls back to the stricter caps.
function derivedKey(): Buffer | null {
  const secret = process.env[SIGN_IN_BROWSER_SECRET_ENV];
  const reason = unusableSecretReason(secret);
  if (reason) {
    if (!warnedUnusableSecret) {
      warnedUnusableSecret = true;
      safeLog.warn(JSON.stringify({ event: SIGN_IN_BROWSER_SECRET_UNUSABLE_EVENT, reason }));
    }
    return null;
  }
  return createHmac("sha256", secret!).update(KEY_LABEL).digest();
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function signature(key: Buffer, id: string, expiresAt: number, email: string): Buffer {
  return createHmac("sha256", key).update(`${VERSION}.${id}.${expiresAt}.${normalizeEmail(email)}`).digest();
}

export function issueSignInBrowserCookie(
  email: string,
  opts: { secure: boolean; now?: number },
): SignInBrowserCookie | null {
  if (!email) return null;
  const key = derivedKey();
  if (!key) return null;
  const id = randomBytes(16).toString("base64url");
  const expiresAt = Math.floor((opts.now ?? Date.now()) / 1000) + SIGN_IN_BROWSER_MAX_AGE_SECONDS;
  const sig = signature(key, id, expiresAt, email).toString("base64url");
  return {
    name: SIGN_IN_BROWSER_COOKIE,
    value: `${VERSION}.${id}.${expiresAt}.${sig}`,
    options: { httpOnly: true, sameSite: "lax", secure: opts.secure, path: "/", maxAge: SIGN_IN_BROWSER_MAX_AGE_SECONDS },
  };
}

export function signInBrowserId(cookieValue: string | undefined, email: string, now: number = Date.now()): string | null {
  if (!cookieValue) return null;
  const key = derivedKey();
  if (!key) return null;
  const parts = cookieValue.split(".");
  if (parts.length !== 4 || parts[0] !== VERSION) return null;
  const [, id, expiresRaw, sigRaw] = parts;
  if (!/^[A-Za-z0-9_-]{22}$/.test(id) || !/^\d{1,12}$/.test(expiresRaw)) return null;
  const expiresAt = Number(expiresRaw);
  if (expiresAt * 1000 <= now) return null;
  const given = Buffer.from(sigRaw, "base64url");
  const expected = signature(key, id, expiresAt, email);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return id;
}
