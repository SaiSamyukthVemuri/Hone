import { isDeskEnabled } from "@/lib/desk/flag";
import { scheduleOwnerSignupAlerts } from "@/lib/platform-alerts/signup-alert-server";
import type { createClient } from "./server";
import { returnToStudio } from "@/lib/auth/return-to";

export async function invitationDestination(
  supabase: Awaited<ReturnType<typeof createClient>>,
  next: string,
  /** The signed-in account. A linked membership may activate a studio's owner, whose ONE signup email is then owed (HON-84). */
  userId: string,
) {
  let dest = next;
  let clearSelection = false;
  // #1878: a remembered Welcome to Hone link names its studio (lib/auth/return-to.ts). The outcomes below keep it, so the
  // owner still reaches that studio: acceptance carries it, and a joined owner opens it through /open-studio (which
  // re-checks ownership). Any other destination is unchanged.
  const studio = returnToStudio(next);
  // An /open-studio destination is kept whole, so a billing email's allowlisted page (#1878) survives the outcomes below.
  const open = studio ? (next.startsWith("/open-studio?") ? next : "/open-studio?studio=" + studio) : null;
  try {
    // A read error is "no status": sign-in is never blocked on the reconcile.
    const { data: rec, error: recError } = await supabase.rpc("reconcile_my_pending_invitation");
    const status =
      !recError && rec && typeof rec === "object"
        ? (rec as { status?: string; choose_studio?: boolean; role?: string })
        : null;
    if (status?.status === "linked" || status?.status === "already_linked") {
      // HON-84: the one place every invitation-linking sign-in passes (the auth callback and the email-code sign-in). Sent after
      // the response, for this signed-in account only; claims nothing for any other studio or on any later sign-in.
      try {
        scheduleOwnerSignupAlerts(userId);
      } catch {
        // Never block sign-in on an operator email.
      }
    }
    if (status?.status === "acceptance_required") {
      dest = studio ? "/accept-invitation?studio=" + studio : "/accept-invitation";
    } else if (status?.status === "conflict") {
      dest = "/no-access?reason=invite-conflict";
    } else if (status?.status === "ambiguous") {
      dest = "/no-access?reason=invite-ambiguous";
    } else if (
      (status?.status === "linked" || status?.status === "already_linked") &&
      status.role === "receptionist" &&
      isDeskEnabled()
    ) {
      clearSelection = status.choose_studio === true;
      dest = clearSelection ? "/desk/choose" : "/desk";
    } else if (
      (status?.status === "linked" || status?.status === "already_linked") &&
      status?.choose_studio === true
    ) {
      // Newly a multi-studio user: force a truthful chooser (clear any
      // selection; middleware routes 2+ memberships w/o selection there).
      // A remembered welcome link opens its studio instead, if this user owns it.
      dest = open ?? "/dashboard";
      clearSelection = true;
    } else if ((status?.status === "linked" || status?.status === "already_linked") && open) {
      // Already joined: the acceptance page has nothing left to do, so open the studio.
      dest = open;
    }
  } catch {
    // Never block sign-in on reconciliation.
  }

  return { dest, clearSelection };
}
