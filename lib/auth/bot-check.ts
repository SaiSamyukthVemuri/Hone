import type { ProviderAuthError } from "./provider-email-limit";

export const BOT_CHECK_SITE_KEY_ENV = "HONE_TURNSTILE_SITE_KEY";
export const BOT_CHECK_SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
export const BOT_CHECK_FAILED_MESSAGE = "We couldn’t confirm that you are a person. Reload the page and try again.";

const SITE_KEY = /^\dx[A-Za-z0-9_-]{20,60}$/;
// Constraint: Cloudflare's published dummy keys always pass, so they protect nothing.
const DUMMY_KEY = /^\dx0{16,}/;

export function botCheckSiteKey(env: Readonly<Record<string, string | undefined>>): string | null {
  const key = env[BOT_CHECK_SITE_KEY_ENV] ?? "";
  return SITE_KEY.test(key) ? key : null;
}

export function botCheckProtects(env: Readonly<Record<string, string | undefined>>): boolean {
  const key = botCheckSiteKey(env);
  return key !== null && !DUMMY_KEY.test(key);
}

export function usableBotToken(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= 2048 ? value : undefined;
}

export function isBotCheckRefusal(error: ProviderAuthError): boolean {
  return error.code === "captcha_failed" || /^captcha /i.test(error.message);
}
