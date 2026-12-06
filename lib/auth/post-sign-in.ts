import type { createClient } from "@/lib/supabase/server";
import { invitationDestination } from "@/lib/supabase/invitation-destination";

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
  // TWIN INTEGRATION ONLY (#1988 + #1989): #1988 moved this routing into lib/supabase/invitation-destination.ts (it adds the Front Desk
  // refusals and the flag-off receptionist page); both sign-in paths delegate to it so they cannot drift apart.
  // TWIN INTEGRATION + #1878: the account id is always passed (HON-84 signup alerts on a linked membership); the receptionist desk landing applies
  // only to the default landing.
  return invitationDestination(supabase, next, userId, explicitNext === null && returnKey === null);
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
