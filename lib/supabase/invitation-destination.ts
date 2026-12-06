import { DESK_NOT_ENABLED_REASON, isDeskEnabled } from "@/lib/desk/flag";
import { receptionistOnlyLandsOnDesk } from "@/lib/auth/receptionist-landing";
import type { EntrySupabase } from "@/lib/desk/entry";
import type { createClient } from "./server";

// Where a freshly signed-in user goes. Shared by the magic-link callback and the sign-in code form, so both land the same person in the same place.
// `defaultLandingUserId` is passed only when the caller fell back to its default landing (no explicit or remembered destination was asked for).
export async function invitationDestination(
  supabase: Awaited<ReturnType<typeof createClient>>,
  next: string,
  defaultLandingUserId: string | null = null,
) {
  let dest = next;
  let clearSelection = false;
  try {
    // A read error is "no status": sign-in is never blocked on the reconcile.
    const { data: rec, error: recError } = await supabase.rpc("reconcile_my_pending_invitation");
    const status =
      !recError && rec && typeof rec === "object"
        ? (rec as { status?: string; choose_studio?: boolean; role?: string })
        : null;
    if (status?.status === "acceptance_required") {
      dest = "/accept-invitation";
    } else if (status?.status === "conflict") {
      dest = "/no-access?reason=invite-conflict";
    } else if (status?.status === "ambiguous") {
      dest = "/no-access?reason=invite-ambiguous";
    } else if (status?.status === "front_desk_off" || status?.status === "seat_limit") {
      // The Front Desk is off for the studio, or no seat is free (0390). The invitation stays pending.
      dest = "/no-access?reason=front-desk-unavailable";
    } else if (
      (status?.status === "linked" || status?.status === "already_linked") &&
      status.role === "receptionist" &&
      isDeskEnabled()
    ) {
      clearSelection = status.choose_studio === true;
      dest = clearSelection ? "/desk/choose" : "/desk";
    } else if (
      (status?.status === "linked" || status?.status === "already_linked") &&
      status.role === "receptionist"
    ) {
      // Desk flag off: say so plainly. /dashboard would fall through to the paid-signup page for a receptionist-only user.
      dest = `/no-access?reason=${DESK_NOT_ENABLED_REASON}`;
    } else if (
      (status?.status === "linked" || status?.status === "already_linked") &&
      status?.choose_studio === true
    ) {
      // Newly a multi-studio user: force a truthful chooser (clear any
      // selection; middleware routes 2+ memberships w/o selection there).
      dest = "/dashboard";
      clearSelection = true;
    }
    // No invitation left to reconcile and no destination was asked for: a user who is only a receptionist signs in to the desk. /dashboard would
    // send them to /no-access and its paid-signup form (they have no practitioner membership).
    if (
      defaultLandingUserId !== null &&
      dest === "/dashboard" &&
      (await receptionistOnlyLandsOnDesk(supabase as unknown as EntrySupabase, defaultLandingUserId))
    ) {
      dest = "/desk";
    }
  } catch {
    // Never block sign-in on reconciliation.
  }

  return { dest, clearSelection };
}
