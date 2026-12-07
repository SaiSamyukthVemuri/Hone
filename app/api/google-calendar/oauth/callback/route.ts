import { type NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import {
  CALENDAR_DISCOVERY_SCOPE,
  DEFAULT_RETURN_PATH,
  OAUTH_NONCE_COOKIE,
} from "@/lib/google-calendar/config";
import {
  hasRequiredEventScopes,
  normalizeGrantedScopes,
  requiredEventScopeFor,
} from "@/lib/google-calendar/destination-scopes";
import {
  exchangeAuthorizationCode,
  fetchCalendarList,
  fetchTokenInfoScopes,
  fetchUserInfo,
} from "@/lib/google-calendar/oauth";
import { consumeOAuthState } from "@/lib/google-calendar/state";
import { encryptGoogleSecret } from "@/lib/google-calendar/token-crypto";
import {
  getConnectionAccountId,
  getOwnConnectionMetadata,
  persistConnectedFromCallback,
} from "@/lib/google-calendar/connection";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function redirect(path: string, gcal: string): NextResponse {
  const origin = getRequiredAppOrigin();
  const url = new URL(path.startsWith("/") ? path : DEFAULT_RETURN_PATH, origin);
  url.searchParams.set("gcal", gcal);
  const res = NextResponse.redirect(url);
  res.cookies.set({ name: OAUTH_NONCE_COOKIE, value: "", path: "/", maxAge: 0 });
  return res;
}

// Security: never log the OAuth code, tokens or PKCE verifier.
export async function GET(request: NextRequest): Promise<NextResponse> {
  const params = request.nextUrl.searchParams;

  if (params.get("error")) return redirect(DEFAULT_RETURN_PATH, "denied");

  const state = params.get("state");
  const code = params.get("code");
  if (!state || !code) return redirect(DEFAULT_RETURN_PATH, "error");

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return redirect("/login", "error");

  const jar = await cookies();
  const nonce = jar.get(OAUTH_NONCE_COOKIE)?.value ?? null;
  const consumed = await consumeOAuthState({ state, nonce, userId: user.id });
  if (!consumed.ok) return redirect(DEFAULT_RETURN_PATH, "error");

  const admin = createAdminClient();
  const { data: prac } = await admin
    .from("practitioners")
    .select("id, active")
    .eq("id", consumed.practitionerId)
    .eq("studio_id", consumed.studioId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (!prac || prac.active !== true) return redirect(consumed.redirectPath, "error");

  const token = await exchangeAuthorizationCode({ code, codeVerifier: consumed.codeVerifier });
  if (!token.ok) return redirect(consumed.redirectPath, "error");

  let grantedScopes = normalizeGrantedScopes(token.grantedScopes);
  if (grantedScopes.length === 0) {
    const ti = await fetchTokenInfoScopes(token.accessToken);
    if (ti.ok) grantedScopes = normalizeGrantedScopes(ti.scopes);
  }

  if (!grantedScopes.includes(CALENDAR_DISCOVERY_SCOPE)) {
    return redirect(consumed.redirectPath, "insufficient_scope");
  }

  const info = await fetchUserInfo(token.accessToken);
  if (!info.ok) return redirect(consumed.redirectPath, "error");

  const existing = await getOwnConnectionMetadata(consumed.studioId, consumed.practitionerId);
  const existingAccountId = await getConnectionAccountId(consumed.studioId, consumed.practitionerId);
  if (existingAccountId !== null && existingAccountId !== info.sub) {
    return redirect(consumed.redirectPath, "account_mismatch");
  }

  const boundMode = consumed.destinationMode;
  if (boundMode !== null) {
    // Security: the destination must not change between start and callback.
    if (!existing || existing.destinationMode !== boundMode) {
      return redirect(consumed.redirectPath, "destination_changed");
    }
    const expected = requiredEventScopeFor(boundMode);
    if (expected === null || expected !== consumed.requiredEventScope) {
      return redirect(consumed.redirectPath, "error");
    }
    if (!hasRequiredEventScopes(boundMode, grantedScopes)) {
      return redirect(consumed.redirectPath, "event_scope_not_granted");
    }
  }

  let writeCalendarId = existing?.writeCalendarId ?? null;
  if (!writeCalendarId && boundMode === null) {
    const list = await fetchCalendarList(token.accessToken);
    writeCalendarId = list.ok
      ? (list.calendars.find((c) => c.primary)?.id ?? list.calendars[0]?.id ?? "primary")
      : "primary";
  }

  let encryptedRefreshToken: string | null = null;
  let refreshTokenLast4: string | null = null;
  let keyVersion = 0;
  if (token.refreshToken) {
    const enc = encryptGoogleSecret(token.refreshToken);
    if (!enc.ok) return redirect(consumed.redirectPath, "error");
    encryptedRefreshToken = enc.ciphertext;
    refreshTokenLast4 = enc.last4;
    keyVersion = enc.keyVersion;
  }

  const persisted = await persistConnectedFromCallback({
    studioId: consumed.studioId,
    practitionerId: consumed.practitionerId,
    googleAccountId: info.sub,
    googleAccountEmail: info.email,
    grantedScopes,
    tokenExpiresAt: new Date(Date.now() + token.expiresInSeconds * 1000).toISOString(),
    writeCalendarId,
    encryptedRefreshToken,
    refreshTokenLast4,
    encryptionKeyVersion: keyVersion || 1,
  });
  if (!persisted.ok) {
    return redirect(
      consumed.redirectPath,
      persisted.reason === "no_refresh_token" ? "reconnect_required" : "error",
    );
  }

  const status = boundMode !== null ? "event_scope_granted" : "connected";
  return redirect(consumed.redirectPath, status);
}
