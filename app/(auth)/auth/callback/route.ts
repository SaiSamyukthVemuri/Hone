import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import {
  captureServerEvent,
  identifyServerUser,
} from "@/lib/analytics/server";
import { isAnalyticsUuid } from "@/lib/analytics/ids";
import { RETURN_TO_COOKIE, returnToDestination, returnToKeyFromCookieHeader } from "@/lib/auth/return-to";
import { isDeskEnabled } from "@/lib/desk/flag";
import { scheduleOwnerSignupAlerts } from "@/lib/platform-alerts/signup-alert-server";
import { receptionistOnlyLandsOnDesk } from "@/lib/auth/receptionist-landing";
import type { EntrySupabase } from "@/lib/desk/entry";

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

      // Existing-account invitation reconciliation. handle_new_user() only
      // provisions the membership when a NEW auth.users row is inserted, so an
      // email that already has a Hone account, invited to a new studio, would
      // otherwise sign in with the invite left 'pending' and land on /no-access.
      // The self-scoped RPC links the membership (copying valid current-version
      // acceptance evidence) or routes to explicit acceptance. It must NEVER
      // block sign-in, so any failure falls through to the default destination.
      let dest = next;
      let clearSelection = false;
      try {
        const { data: rec } = await supabase.rpc(
          "reconcile_my_pending_invitation",
        );
        const status =
          rec && typeof rec === "object"
            ? (rec as { status?: string; choose_studio?: boolean; role?: string })
            : null;
        // HON-84: a membership was just linked at sign-in. If it activated a studio's owner, that studio's one signup email is
        // owed (0413); send it after the response. Claims nothing for any other studio or on any later sign-in.
        if (status?.status === "linked" || status?.status === "already_linked") {
          scheduleOwnerSignupAlerts(data.user.id);
        }
        if (status?.status === "acceptance_required") {
          dest = "/accept-invitation";
        } else if (status?.status === "conflict") {
          dest = "/no-access?reason=invite-conflict";
        } else if (status?.status === "ambiguous") {
          dest = "/no-access?reason=invite-ambiguous";
        } else if (
          (status?.status === "linked" || status?.status === "already_linked") &&
          status?.role === "receptionist" &&
          isDeskEnabled()
        ) {
          // A front-desk membership lands on the desk; two or more desk studios go through the receptionist chooser. With the desk flag OFF this
          // branch is skipped and the ordinary path decides.
          dest = status.choose_studio === true ? "/desk/choose" : "/desk";
          clearSelection = status.choose_studio === true;
        } else if (
          (status?.status === "linked" ||
            status?.status === "already_linked") &&
          status?.choose_studio === true
        ) {
          // Newly a multi-studio user: force a truthful chooser (clear any
          // selection; middleware routes 2+ memberships w/o selection there).
          dest = "/dashboard";
          clearSelection = true;
        }
        // No invitation left to reconcile and no destination was asked for: a user who is only a receptionist signs in to the desk. /dashboard would
        // send them to /no-access and its paid-signup form (they have no practitioner membership).
        if (dest === "/dashboard" && explicitNext === null && returnKey === null && (await receptionistOnlyLandsOnDesk(supabase as unknown as EntrySupabase, data.user.id))) {
          dest = "/desk";
        }
      } catch {
        // Never block sign-in on reconciliation.
      }

      // Treat the caller's destination as a path, never an origin suffix.
      // URL parsing also normalizes backslashes/control characters; compare
      // origins after that normalization before emitting a redirect.
      let destination = new URL("/dashboard", origin);
      if (dest.startsWith("/")) {
        try {
          const candidate = new URL(dest, origin);
          if (candidate.origin === origin) destination = candidate;
        } catch {
          // Malformed destinations keep the ordinary signed-in landing page.
        }
      }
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
