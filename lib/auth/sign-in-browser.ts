import { createHmac, randomBytes, timingSafeEqual } from "crypto";

export const SIGN_IN_BROWSER_COOKIE = "hone_signin_browser";
export const SIGN_IN_BROWSER_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

const VERSION = "v1";
const KEY_LABEL = "hone:practitioner-sign-in-browser:v1";

export type SignInBrowserCookie = {
  name: string;
  value: string;
  options: { httpOnly: true; sameSite: "lax"; secure: boolean; path: "/"; maxAge: number };
};

function derivedKey(): Buffer | null {
  const secret = process.env.APPOINTMENT_SIGNING_SECRET;
  if (!secret) return null;
  return createHmac("sha256", secret).update(KEY_LABEL).digest();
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
  const key = derivedKey();
  if (!key || !email) return null;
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
