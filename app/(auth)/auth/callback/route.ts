import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import {
  captureServerEvent,
  identifyServerUser,
} from "@/lib/analytics/server";
import { isAnalyticsUuid } from "@/lib/analytics/ids";
import { RETURN_TO_COOKIE, returnToDestination, returnToKeyFromCookieHeader } from "@/lib/auth/return-to";
import { resolvePostSignInDestination, sameOriginDestination } from "@/lib/auth/post-sign-in";

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  // HON-7. An explicit `next` keeps its existing meaning. Without one, a signed-out visit to an allowlisted internal page left a KEY in a cookie; it is
  // looked up in a fixed table, never used as a path. The reconciliation outcomes below still override either.
  const explicitNext = searchParams.get("next");
  const returnKey = explicitNext === null ? returnToKeyFromCookieHeader(request.headers.get("cookie")) : null;
  const next = explicitNext ?? returnToDestination(returnKey) ?? "/dashboard";

  if (code) {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error && data.user) {
      // Post-response, bounded: sign-in must never fail or stall because
      // PostHog is unavailable (P1/P2-ANALYTICS-03). Identify by opaque UUID
      // only; the (app) layout re-identifies with the validated coarse role.
      if (isAnalyticsUuid(data.user.id)) {
        identifyServerUser({ id: data.user.id });
        captureServerEvent({
          actor: { kind: "user", id: data.user.id },
          event: "user_signed_in",
          properties: { provider: "magic_link" },
        });
      }

      // Reconciliation and the landing page live in lib/auth/post-sign-in.ts, shared with the sign-in code action.
      const { dest, clearSelection } = await resolvePostSignInDestination(supabase, data.user.id, { next, explicitNext, returnKey });
      const destination = sameOriginDestination(dest, origin);
      const response = NextResponse.redirect(destination);
      if (clearSelection) {
        response.cookies.delete("hone_selected_studio");
      }
      return clearReturnKey(request, response);
    }
  }

  // A failed exchange or a missing code clears the key too, so an unrelated sign-in later in the same browser cannot inherit it.
  return clearReturnKey(request, NextResponse.redirect(`${origin}/login?error=auth`));
}

// The key is single-use on EVERY exit of this route.
function clearReturnKey(request: Request, response: NextResponse): NextResponse {
  if (request.headers.get("cookie")?.includes(RETURN_TO_COOKIE)) response.cookies.delete(RETURN_TO_COOKIE);
  return response;
}
