import { getRequiredAppOrigin } from "@/lib/app-origin";
import { sendStudioSignupAlert } from "@/lib/platform-alerts/signup-alert-server";
import type { createAdminClient } from "@/lib/supabase/admin-server";
import { drainPaidSignupAlert, type PaidSignupAlertClaim, type PaidSignupAlertDrain } from "./paid-studio-alert";

type Admin = ReturnType<typeof createAdminClient>;

/** Drain the paid signup email of one attempt (null: the oldest due one) through the service-role-only 0389 commands. */
export function drainPaidSignupAlertWith(admin: Admin) {
  return async (attempt: string | null): Promise<PaidSignupAlertDrain> =>
    drainPaidSignupAlert(attempt, {
      store: {
        async claim(p_attempt) {
          const { data, error } = await admin.rpc("claim_hone_paid_signup_alert", { p_attempt });
          if (error) throw new Error("paid_signup_alert_store_unavailable");
          return (data ?? null) as PaidSignupAlertClaim | null;
        },
        async finish(p_attempt, p_settled) {
          const { error } = await admin.rpc("finish_hone_paid_signup_alert", { p_attempt, p_settled });
          if (error) throw new Error("paid_signup_alert_store_unavailable");
        },
      },
      send: sendStudioSignupAlert,
      origin: getRequiredAppOrigin(),
    });
}
