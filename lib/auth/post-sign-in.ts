import type { createClient } from "@/lib/supabase/server";
import { isDeskEnabled } from "@/lib/desk/flag";
import { receptionistOnlyLandsOnDesk } from "@/lib/auth/receptionist-landing";
import type { EntrySupabase } from "@/lib/desk/entry";
import { dbErrorCode } from "@/lib/logging/error-class";

// Where a person lands once a Supabase session exists. Shared by the PKCE callback (app/(auth)/auth/callback/route.ts) and the sign-in code
// action (app/(auth)/login/actions.ts) so the two sign-in paths cannot drift apart.

type ServerSupabase = Awaited<ReturnType<typeof createClient>>;

export type PostSignInRouting = { dest: string; clearSelection: boolean };

export async function resolvePostSignInDestination(
  supabase: ServerSupabase,
  userId: string,
  opts: { next: string; explicitNext: string | null; returnKey: string | null },
): Promise<PostSignInRouting> {
  const { next, explicitNext, returnKey } = opts;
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
    const { data: rec, error: recError } = await supabase.rpc(
      "reconcile_my_pending_invitation",
    );
    // A failed reconciliation read is NOT "no pending invitation": it keeps the default destination and skips the no-invitation desk landing
    // below, which may only follow a read that answered. It never blocks sign-in. The log line carries a closed code, never the error text.
    if (recError) {
      console.error(
        JSON.stringify({
          event: "invitation_reconcile_read_failed",
          code: dbErrorCode(recError),
          timestamp: new Date().toISOString(),
        }),
      );
      return { dest, clearSelection };
    }
    const status =
      rec && typeof rec === "object"
        ? (rec as { status?: string; choose_studio?: boolean; role?: string })
        : null;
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
    if (dest === "/dashboard" && explicitNext === null && returnKey === null && (await receptionistOnlyLandsOnDesk(supabase as unknown as EntrySupabase, userId))) {
      dest = "/desk";
    }
  } catch {
    // Never block sign-in on reconciliation.
  }
  return { dest, clearSelection };
}

/**
 * Treat the caller's destination as a path, never an origin suffix. URL parsing also normalizes backslashes/control characters; compare origins
 * after that normalization. Anything that is not a same-origin path keeps the ordinary signed-in landing page.
 */
export function sameOriginDestination(dest: string, origin: string): URL {
  let destination = new URL("/dashboard", origin);
  if (dest.startsWith("/")) {
    try {
      const candidate = new URL(dest, origin);
      if (candidate.origin === origin) destination = candidate;
    } catch {
      // Malformed destinations keep the ordinary signed-in landing page.
    }
  }
  return destination;
}
