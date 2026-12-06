import type { createClient } from "@/lib/supabase/server";
import { invitationDestination } from "@/lib/supabase/invitation-destination";
import { receptionistOnlyLandsOnDesk } from "@/lib/auth/receptionist-landing";
import type { EntrySupabase } from "@/lib/desk/entry";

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
  // Existing-account invitation reconciliation, through the ONE shared resolver (lib/supabase/invitation-destination.ts), which
  // the owner sign-in on /signup uses too. handle_new_user() only provisions the membership when a NEW auth.users row is
  // inserted, so an email that already has a Hone account, invited to a new studio, would otherwise sign in with the invite
  // left 'pending' and land on /no-access. The resolver links the membership or routes to explicit acceptance, starts the
  // owner's signup email (HON-84), and keeps a remembered studio link (#1878). It never blocks sign-in.
  const { dest: invited, clearSelection, answered } = await invitationDestination(supabase, next, userId);
  let dest = invited;
  try {
    // No invitation left to reconcile and no destination was asked for: a user who is only a receptionist signs in to the desk. /dashboard would
    // send them to /no-access and its paid-signup form (they have no practitioner membership). Only after a read that ANSWERED (#2017).
    if (answered && dest === "/dashboard" && explicitNext === null && returnKey === null && (await receptionistOnlyLandsOnDesk(supabase as unknown as EntrySupabase, userId))) {
      dest = "/desk";
    }
  } catch {
    // Never block sign-in if the receptionist lookup fails.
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
