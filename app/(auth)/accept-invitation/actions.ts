"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { clearSelectedStudioId } from "@/lib/supabase/selected-studio";
import { DESK_NOT_ENABLED_REASON, isDeskEnabled } from "@/lib/desk/flag";
import { scheduleOwnerSignupAlerts } from "@/lib/platform-alerts/signup-alert-server";

export type AcceptState = { error: string } | null;

// THE authoritative acceptance point. The browser cannot call the acceptance
// command directly (it is service-role only). This trusted server adapter:
//   1. validates the unchecked-by-default current-policy checkbox;
//   2. resolves the authenticated user from the session;
//   3. calls admin_accept_pending_invitation(p_user_id) via the service-role
//      client, passing ONLY the session user id: the command derives the
//      verified email + current policy versions internally and accepts no
//      email/studio/role/timestamps/versions from the browser.
export async function acceptInvitationAction(
  _prev: AcceptState,
  formData: FormData,
): Promise<AcceptState> {
  const consent = formData.get("consent");
  if (consent !== "on" && consent !== "true") {
    return {
      error:
        "Please confirm you agree to the current Terms of Service and Privacy Policy.",
    };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  // Service-role acceptance command; the browser cannot reach it.
  const admin = createAdminClient();
  const { data: rec, error } = await admin.rpc(
    "admin_accept_pending_invitation",
    { p_user_id: user.id },
  );
  if (error) {
    return { error: "Something went wrong. Please try again." };
  }

  const res = (rec && typeof rec === "object" ? rec : {}) as {
    status?: string;
    choose_studio?: boolean;
    role?: string;
  };

  if (res.status === "conflict") redirect("/no-access?reason=invite-conflict");
  if (res.status === "ambiguous") redirect("/no-access?reason=invite-ambiguous");
  if (res.status === "no_invitation") redirect("/no-access");
  // The studio's Front Desk is not switched on, or every seat is taken (0390). The invitation stays pending; nothing was linked.
  if (res.status === "front_desk_off" || res.status === "seat_limit") redirect("/no-access?reason=front-desk-unavailable");

  // Complete acceptance only when the governed command confirms success.
  // Missing or unknown responses must not clear selection or imply a join.
  if (res.status !== "linked" && res.status !== "already_linked") {
    return { error: "Something went wrong. Please try again." };
  }

  // HON-84: the acceptance is confirmed. If it activated a studio's owner, that studio's one signup email is owed (0413); send
  // it after the response. A repeated submission finds nothing owed.
  scheduleOwnerSignupAlerts(user.id);

  // A front-desk acceptance lands on the desk, whatever other memberships the person holds: the practitioner gate only reroutes users with NO
  // practitioner membership, so a practitioner elsewhere would otherwise stay in the practitioner app. Reached only after the success check above, so an
  // unconfirmed acceptance never routes anywhere. With the desk flag OFF /desk does not exist, so the ordinary path below runs (and the gate decides).
  // Two or more front-desk studios: clear the cookie and let the chooser ask, never auto-pick.
  if (res.role === "receptionist" && isDeskEnabled()) {
    if (res.choose_studio === true) {
      await clearSelectedStudioId();
      redirect("/desk/choose");
    }
    redirect("/desk");
  }
  // Flag off: the membership is real but the desk is not available on this deployment. Say so; /dashboard would show the paid-signup page.
  if (res.role === "receptionist") redirect(`/no-access?reason=${DESK_NOT_ENABLED_REASON}`);

  // linked / already_linked. Force the chooser for a newly multi-studio user.
  if (res.choose_studio === true) {
    await clearSelectedStudioId();
  }
  redirect("/dashboard");
}
