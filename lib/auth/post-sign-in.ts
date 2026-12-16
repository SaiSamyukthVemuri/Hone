import type { createClient } from "@/lib/supabase/server";
import { invitationDestination } from "@/lib/supabase/invitation-destination";
import { receptionistOnlyLandsOnDesk } from "@/lib/auth/receptionist-landing";
import type { EntrySupabase } from "@/lib/desk/entry";

type ServerSupabase = Awaited<ReturnType<typeof createClient>>;

export type PostSignInRouting = { dest: string; clearSelection: boolean };

export async function resolvePostSignInDestination(
  supabase: ServerSupabase,
  userId: string,
  opts: { next: string; explicitNext: string | null; returnKey: string | null },
): Promise<PostSignInRouting> {
  const { next, explicitNext, returnKey } = opts;
  const { dest: invited, clearSelection, answered } = await invitationDestination(supabase, next, userId);
  let dest = invited;
  try {
    if (answered && dest === "/dashboard" && explicitNext === null && returnKey === null && (await receptionistOnlyLandsOnDesk(supabase as unknown as EntrySupabase, userId))) {
      dest = "/desk";
    }
  } catch {
  }
  return { dest, clearSelection };
}

export function sameOriginDestination(dest: string, origin: string): URL {
  let destination = new URL("/dashboard", origin);
  if (dest.startsWith("/")) {
    try {
      const candidate = new URL(dest, origin);
      if (candidate.origin === origin && !candidate.pathname.startsWith("//")) destination = candidate;
    } catch {
    }
  }
  return destination;
}
