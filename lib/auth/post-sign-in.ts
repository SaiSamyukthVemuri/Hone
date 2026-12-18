import type { createClient } from "@/lib/supabase/server";
import { DESK_NOT_ENABLED_REASON, isDeskEnabled } from "@/lib/desk/flag";
import { receptionistOnlyLandsOnDesk } from "@/lib/auth/receptionist-landing";
import type { EntrySupabase } from "@/lib/desk/entry";
import { dbErrorCode } from "@/lib/logging/error-class";

type ServerSupabase = Awaited<ReturnType<typeof createClient>>;

export type PostSignInRouting = { dest: string; clearSelection: boolean };

export async function resolvePostSignInDestination(
  supabase: ServerSupabase,
  userId: string,
  opts: { next: string; explicitNext: string | null; returnKey: string | null },
): Promise<PostSignInRouting> {
  const { next, explicitNext, returnKey } = opts;
  let dest = next;
  let clearSelection = false;
  try {
    const { data: rec, error: recError } = await supabase.rpc(
      "reconcile_my_pending_invitation",
    );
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
    if (status?.status === "acceptance_required" || status?.status === "ambiguous") {
      dest = "/accept-invitation";
    } else if (status?.status === "conflict") {
      dest = "/no-access?reason=invite-conflict";
    } else if (status?.status === "front_desk_off" || status?.status === "seat_limit") {
      dest = "/no-access?reason=front-desk-unavailable";
    } else if (
      (status?.status === "linked" || status?.status === "already_linked") &&
      status?.role === "receptionist" &&
      isDeskEnabled()
    ) {
      dest = status.choose_studio === true ? "/desk/choose" : "/desk";
      clearSelection = status.choose_studio === true;
    } else if (
      (status?.status === "linked" || status?.status === "already_linked") &&
      status?.role === "receptionist"
    ) {
      dest = `/no-access?reason=${DESK_NOT_ENABLED_REASON}`;
    } else if (
      (status?.status === "linked" ||
        status?.status === "already_linked") &&
      status?.choose_studio === true
    ) {
      dest = "/dashboard";
      clearSelection = true;
    }
    if (dest === "/dashboard" && explicitNext === null && returnKey === null && (await receptionistOnlyLandsOnDesk(supabase as unknown as EntrySupabase, userId))) {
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
