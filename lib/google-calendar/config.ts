import "server-only";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { isE2eFakeGoogleEnabled } from "./e2e/fake-google-guard";

export const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";
export const GOOGLE_USERINFO_ENDPOINT = "https://openidconnect.googleapis.com/v1/userinfo";
export const GOOGLE_TOKENINFO_ENDPOINT = "https://oauth2.googleapis.com/tokeninfo";
export const GOOGLE_CALENDAR_LIST_ENDPOINT =
  "https://www.googleapis.com/calendar/v3/users/me/calendarList";
export const GOOGLE_CALENDARS_ENDPOINT =
  "https://www.googleapis.com/calendar/v3/calendars";

export const PHASE_A_SCOPES = [
  "openid",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
] as const;

export const PHASE_B_ADDITIONAL_SCOPES = [
  "https://www.googleapis.com/auth/calendar.app.created",
  "https://www.googleapis.com/auth/calendar.events.owned",
  "https://www.googleapis.com/auth/calendar.readonly",
] as const;

export const REQUESTED_SCOPES = PHASE_A_SCOPES;

export const CALENDAR_DISCOVERY_SCOPE = PHASE_A_SCOPES[2];

export const OAUTH_CALLBACK_PATH = "/api/google-calendar/oauth/callback";

export function getOAuthRedirectUri(): string {
  return `${getRequiredAppOrigin()}${OAUTH_CALLBACK_PATH}`;
}

export const OAUTH_FAKE_AUTHORIZE_PATH = "/api/google-calendar/e2e/authorize";

export function getAuthorizeEndpoint(): string {
  if (isE2eFakeGoogleEnabled()) {
    return `${getRequiredAppOrigin()}${OAUTH_FAKE_AUTHORIZE_PATH}`;
  }
  return GOOGLE_AUTH_ENDPOINT;
}

const ALLOWED_RETURN_PATHS = new Set<string>([
  "/settings/profile",
  "/settings/integrations",
  "/settings/integrations/google-calendar",
]);
export const DEFAULT_RETURN_PATH = "/settings/profile";

export function safeReturnPath(candidate: string | null | undefined): string {
  if (candidate && ALLOWED_RETURN_PATHS.has(candidate)) return candidate;
  return DEFAULT_RETURN_PATH;
}

export type GoogleOAuthClient = { clientId: string; clientSecret: string };

export function getGoogleOAuthClient(): GoogleOAuthClient | null {
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

export function oauthCookieSecure(): boolean {
  return getRequiredAppOrigin().startsWith("https://");
}

export const OAUTH_NONCE_COOKIE = "gcal_oauth_nonce";
export const OAUTH_STATE_TTL_SECONDS = 600;
