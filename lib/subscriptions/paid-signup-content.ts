import { getRequiredAppOrigin } from "@/lib/app-origin";
import type { SignupAlertMessage } from "@/lib/platform-alerts/signup-alert";
import type { createAdminClient } from "@/lib/supabase/admin-server";
import { renderPaidStudioAlert } from "./paid-studio-alert";

type Admin = ReturnType<typeof createAdminClient>;

/**
 * HON-84 + HON-70: the paid wording for a studio created by a paid signup (null for any other studio), so the activation path and
 * 0413's daily sweep announce a paid studio exactly as the paid path does: same plan, creation time and origin, so the same bytes
 * under the studio's one key. Throws when the record cannot be read, so the caller sends nothing rather than the wrong wording.
 */
export function paidSignupContentFor(admin: Admin) {
  return async (studioId: string): Promise<SignupAlertMessage | null> => {
    const { data, error } = await admin.rpc("read_hone_paid_signup_content", { p_studio: studioId });
    if (error) throw new Error("paid_signup_content_unavailable");
    if (!data) return null;
    const row = data as { plan: string; created: string };
    return renderPaidStudioAlert(row, getRequiredAppOrigin());
  };
}
