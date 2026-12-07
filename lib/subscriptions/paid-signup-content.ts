import { getRequiredAppOrigin } from "@/lib/app-origin";
import type { SignupAlertMessage } from "@/lib/platform-alerts/signup-alert";
import type { createAdminClient } from "@/lib/supabase/admin-server";
import { renderPaidStudioAlert } from "./paid-studio-alert";

type Admin = ReturnType<typeof createAdminClient>;

export function paidSignupContentFor(admin: Admin) {
  return async (studioId: string): Promise<SignupAlertMessage | null> => {
    const { data, error } = await admin.rpc("read_hone_paid_signup_content", { p_studio: studioId });
    if (error) throw new Error("paid_signup_content_unavailable");
    if (!data) return null;
    const row = data as { plan: string; created: string };
    return renderPaidStudioAlert(row, getRequiredAppOrigin());
  };
}
