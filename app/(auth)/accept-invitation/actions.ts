"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { clearSelectedStudioId } from "@/lib/supabase/selected-studio";
import { isDeskEnabled } from "@/lib/desk/flag";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";
import { scheduleOwnerSignupAlerts } from "@/lib/platform-alerts/signup-alert-server";

export type AcceptState = { error: string } | null;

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

  if (res.status !== "linked" && res.status !== "already_linked") {
    return { error: "Something went wrong. Please try again." };
  }

  scheduleOwnerSignupAlerts(user.id);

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
