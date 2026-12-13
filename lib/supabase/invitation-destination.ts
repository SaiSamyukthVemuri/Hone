import { createAdminClient } from "./admin-server";
import { isDeskEnabled } from "@/lib/desk/flag";
import { scheduleOwnerSignupAlerts } from "@/lib/platform-alerts/signup-alert-server";
import type { createClient } from "./server";
import { returnToStudio } from "@/lib/auth/return-to";
import { dbErrorCode } from "@/lib/logging/error-class";

export async function invitationDestination(
  supabase: Awaited<ReturnType<typeof createClient>>,
  next: string,
  userId: string,
) {
  let dest = next;
  let clearSelection = false;
  let answered = false;
  const studio = returnToStudio(next);
  const open = studio ? (next.startsWith("/open-studio?") ? next : "/open-studio?studio=" + studio) : null;
  try {
    const { data: rec, error: recError } = await supabase.rpc("reconcile_my_pending_invitation");
    if (recError) {
      console.error(
        JSON.stringify({ event: "invitation_reconcile_read_failed", code: dbErrorCode(recError), timestamp: new Date().toISOString() }),
      );
      return { dest, clearSelection, answered };
    }
    answered = true;
    const status =
      rec && typeof rec === "object"
        ? (rec as { status?: string; choose_studio?: boolean; role?: string })
        : null;
    if (status?.status === "linked" || status?.status === "already_linked") {
      try {
        scheduleOwnerSignupAlerts(userId);
      } catch {
      }
    }
    if (status?.status === "acceptance_required" || status?.status === "ambiguous") {
      dest = studio ? "/accept-invitation?studio=" + studio : "/accept-invitation";
      if (next.startsWith("/no-access?plan=") && await hasOnlyTeamInvitations(supabase, userId)) dest = next;
    } else if (status?.status === "conflict") {
      dest = "/no-access?reason=invite-conflict";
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
      dest = open ?? "/dashboard";
      clearSelection = true;
    } else if ((status?.status === "linked" || status?.status === "already_linked") && open) {
      dest = open;
    }
  } catch {
  }

  return { dest, clearSelection, answered };
}

async function hasOnlyTeamInvitations(supabase: Awaited<ReturnType<typeof createClient>>, userId: string): Promise<boolean> {
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user?.email || !user.email_confirmed_at || user.id !== userId) return false;

  const pending = createAdminClient().from("pending_invitations")
    .select("id")
    .eq("status", "pending")
    .eq("operator_origin", true);
  // Security: Escape wildcard characters in the verified address before the privileged lookup.
  const lookup = user.email.includes("*")
    ? pending.in("email", [...new Set([user.email, user.email.toLowerCase()])])
    : pending.ilike("email", user.email.replace(/[\\%_]/g, "\\$&"));
  const { data, error } = await lookup.limit(1);
  return !error && Array.isArray(data) && data.length === 0;
}
