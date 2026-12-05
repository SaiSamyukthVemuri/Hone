import "server-only";
import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { FROM_ADDRESS, getResendTransport } from "@/lib/email/client";
import {
  deliverOwnerSignupAlerts,
  deliverStudioSignupAlert,
  type SignupAlertClaim,
  type SignupAlertDeps,
  type SignupAlertMessage,
  type SignupAlertStore,
} from "./signup-alert";

// HON-84: the server wiring of the one-per-studio signup email (signup-alert.ts). The 0413 commands are service-role only;
// this module passes them nothing but the signed-in account id (activation) or the provisioned studio id (paid, #1878).
// A missing command (an app deployed before 0413 applied) reads as "nothing to send": the store throws, the sender returns.

type Row = { studio_id: string; attempt_id: string; delivery_key: string };
const toClaim = (x: Row): SignupAlertClaim => ({ studioId: x.studio_id, attemptId: x.attempt_id, deliveryKey: x.delivery_key });

export function signupAlertStore(admin: ReturnType<typeof createAdminClient>): SignupAlertStore {
  return {
    async claimForOwner(userId) {
      const { data, error } = await admin.rpc("claim_owner_signup_alerts", { p_user_id: userId });
      if (error) throw new Error("signup_alert_store_unavailable");
      return ((data ?? []) as Row[]).map(toClaim);
    },
    async claimForStudio(studioId) {
      const { data, error } = await admin.rpc("claim_studio_signup_alert", { p_studio_id: studioId });
      if (error) throw new Error("signup_alert_store_unavailable");
      const row = ((data ?? []) as Row[])[0];
      return row ? toClaim(row) : null;
    },
    async finish(claim, result) {
      const { error } = await admin.rpc("record_studio_signup_alert_result", {
        p_studio_id: claim.studioId,
        p_attempt_id: claim.attemptId,
        p_status: result,
      });
      if (error) throw new Error("signup_alert_store_unavailable");
    },
  };
}

function serverDeps(): SignupAlertDeps {
  return {
    store: signupAlertStore(createAdminClient()),
    transport: getResendTransport() as unknown as SignupAlertDeps["transport"],
    env: process.env,
    from: FROM_ADDRESS,
  };
}

/** Run after the response: sign-in must never wait on, or fail because of, an operator email. Never throws. */
function afterResponse(work: () => Promise<unknown>): void {
  const run = () => work().catch(() => undefined);
  try {
    after(run);
  } catch {
    void run();
  }
}

/** Activation path: an owner invitation was just linked for this signed-in account. */
export function scheduleOwnerSignupAlerts(userId: string): void {
  afterResponse(async () => deliverOwnerSignupAlerts(userId, serverDeps()));
}

/** Paid path (#1878): the studio was just provisioned, or a replay found it provisioned. Awaitable for a webhook or worker. */
export async function sendStudioSignupAlert(studioId: string, render?: () => SignupAlertMessage) {
  try {
    return await deliverStudioSignupAlert(studioId, serverDeps(), render);
  } catch {
    return { claimed: 0, sent: 0 } as const;
  }
}
