import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import {
  captureServerEvent,
  identifyServerUser,
} from "@/lib/analytics/server";
import { isAnalyticsUuid } from "@/lib/analytics/ids";
import { RETURN_TO_COOKIE, returnToDestination, returnToKeyFromCookieHeader } from "@/lib/auth/return-to";
import { resolvePostSignInDestination, sameOriginDestination } from "@/lib/auth/post-sign-in";
import { issueSignInBrowserCookie } from "@/lib/auth/sign-in-browser";

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const explicitNext = searchParams.get("next");
  const returnKey = explicitNext === null ? returnToKeyFromCookieHeader(request.headers.get("cookie")) : null;
  const next = explicitNext ?? returnToDestination(returnKey) ?? "/dashboard";

  if (code) {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error && data.user) {
      if (isAnalyticsUuid(data.user.id)) {
        identifyServerUser({ id: data.user.id });
        captureServerEvent({
          actor: { kind: "user", id: data.user.id },
          event: "user_signed_in",
          properties: { provider: "magic_link" },
        });
      }

      const { dest, clearSelection } = await resolvePostSignInDestination(supabase, data.user.id, { next, explicitNext, returnKey });
      const destination = sameOriginDestination(dest, origin);
      const response = NextResponse.redirect(destination);
      if (clearSelection) {
        response.cookies.delete("hone_selected_studio");
      }
      const trusted = data.user.email ? issueSignInBrowserCookie(data.user.email, { secure: new URL(origin).protocol === "https:" }) : null;
      if (trusted) response.cookies.set(trusted.name, trusted.value, trusted.options);
      return clearReturnKey(request, response);
    }
  }

  // Constraint: a buyer whose link fails goes back to sign-up with the plan; the login page is for invited people.
  if (explicitNext !== null && /^\/signup(\?|$)/.test(explicitNext)) {
    const signup = sameOriginDestination(explicitNext, origin);
    signup.searchParams.set("error_code", "link");
    return clearReturnKey(request, NextResponse.redirect(signup));
  }
  return clearReturnKey(request, NextResponse.redirect(`${origin}/login?error=auth`));
}

function clearReturnKey(request: Request, response: NextResponse): NextResponse {
  if (request.headers.get("cookie")?.includes(RETURN_TO_COOKIE)) response.cookies.delete(RETURN_TO_COOKIE);
  return response;
}
