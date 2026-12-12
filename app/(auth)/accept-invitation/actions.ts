"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { clearSelectedStudioId } from "@/lib/supabase/selected-studio";
import { isDeskEnabled } from "@/lib/desk/flag";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";
import { scheduleOwnerSignupAlerts } from "@/lib/platform-alerts/signup-alert-server";
import { isInvitationId, isMissingFunction, loadInvitationChoices } from "@/lib/auth/invitation-choices";

export type AcceptState = { error: string } | null;

type AcceptResult = { status?: string; choose_studio?: boolean; role?: string };

const CONSENT_REQUIRED =
  "Please confirm you agree to the current Terms of Service and Privacy Policy.";
const GENERIC_FAILURE = "Something went wrong. Please try again.";
const CHOOSER_UNAVAILABLE =
  "We couldn't load your invitations. Please contact the studio or Hone support.";
const NO_LONGER_AVAILABLE =
  "This invitation is no longer available. Choose another, or ask the studio to send a new one.";
const EXPIRED = "This invitation has expired. Ask the studio to send a new one.";

function hasConsent(formData: FormData): boolean {
  const consent = formData.get("consent");
  return consent === "on" || consent === "true";
}

async function finishAcceptance(res: AcceptResult, userId: string, formData: FormData): Promise<never> {
  scheduleOwnerSignupAlerts(userId);

  if (res.role === "receptionist" && isDeskEnabled()) {
    if (res.choose_studio === true) {
      await clearSelectedStudioId();
      redirect("/desk/choose");
    }
    redirect("/desk");
  }

  if (res.choose_studio === true) {
    await clearSelectedStudioId();
  }
  const studio = formData.get("studio");
  if (typeof studio === "string" && STUDIO_ID_SHAPE.test(studio)) redirect("/open-studio?studio=" + studio);
  redirect("/dashboard");
}

export async function acceptInvitationAction(
  _prev: AcceptState,
  formData: FormData,
): Promise<AcceptState> {
  if (!hasConsent(formData)) return { error: CONSENT_REQUIRED };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const admin = createAdminClient();
  const { data: rec, error } = await admin.rpc(
    "admin_accept_pending_invitation",
    { p_user_id: user.id },
  );
  if (error) {
    return { error: GENERIC_FAILURE };
  }

  const res = (rec && typeof rec === "object" ? rec : {}) as AcceptResult;

  if (res.status === "conflict") redirect("/no-access?reason=invite-conflict");
  if (res.status === "ambiguous") redirect("/accept-invitation");
  if (res.status === "no_invitation") redirect("/no-access");

  if (res.status !== "linked" && res.status !== "already_linked") {
    return { error: GENERIC_FAILURE };
  }

  return finishAcceptance(res, user.id, formData);
}

// Security: the id must be the session user's own; the command re-checks address and expiry.
export async function acceptChosenInvitationAction(
  _prev: AcceptState,
  formData: FormData,
): Promise<AcceptState> {
  if (!hasConsent(formData)) return { error: CONSENT_REQUIRED };
  const invitationId = formData.get("invitation_id");
  if (!isInvitationId(invitationId)) return { error: "Choose the studio you want to join." };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const own = await loadInvitationChoices(supabase);
  if (own.status !== "ok") return { error: CHOOSER_UNAVAILABLE };
  if (!own.choices.some((c) => c.id === invitationId)) return { error: NO_LONGER_AVAILABLE };

  const admin = createAdminClient();
  const { data: rec, error } = await admin.rpc("admin_accept_pending_invitation", {
    p_user_id: user.id,
    p_invitation_id: invitationId,
  });
  if (error) {
    return { error: isMissingFunction(error) ? CHOOSER_UNAVAILABLE : GENERIC_FAILURE };
  }

  const res = (rec && typeof rec === "object" ? rec : {}) as AcceptResult;

  if (res.status === "conflict") redirect("/no-access?reason=invite-conflict");
  if (res.status === "expired") return { error: EXPIRED };
  if (res.status === "no_invitation") return { error: NO_LONGER_AVAILABLE };
  if (res.status !== "linked" && res.status !== "already_linked") {
    return { error: GENERIC_FAILURE };
  }

  return finishAcceptance(res, user.id, formData);
}
