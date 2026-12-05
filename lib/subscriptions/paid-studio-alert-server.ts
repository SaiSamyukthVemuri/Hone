import { getRequiredAppOrigin } from "@/lib/app-origin";
import { FROM_ADDRESS, getResendTransport } from "@/lib/email/client";
import type { createAdminClient } from "@/lib/supabase/admin-server";
import { deliverPaidStudioAlert, type PaidStudioAlertClaim, type PaidStudioAlertResult } from "./paid-studio-alert";

type Admin = ReturnType<typeof createAdminClient>;

/** Send the paid-studio alert of one attempt (null: the oldest due one) through the service-role-only 0389 commands. */
export function deliverPaidStudioAlertWith(admin: Admin) {
  return async (attempt: string | null): Promise<PaidStudioAlertResult> =>
    deliverPaidStudioAlert(attempt, {
      store: {
        async claim(p_attempt) {
          const { data, error } = await admin.rpc("claim_hone_paid_studio_alert", { p_attempt });
          if (error) throw new Error("alert_store_unavailable");
          return (data ?? null) as PaidStudioAlertClaim | null;
        },
        async finish(p_studio, p_lease, p_sent) {
          const { error } = await admin.rpc("finish_hone_paid_studio_alert", { p_studio, p_lease, p_sent });
          if (error) throw new Error("alert_store_unavailable");
        },
      },
      transport: getResendTransport(),
      env: process.env,
      origin: getRequiredAppOrigin(),
      from: FROM_ADDRESS,
    });
}
