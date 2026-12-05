import "server-only";
import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { FROM_ADDRESS, getResendTransport } from "@/lib/email/client";
import { paidSignupContentFor } from "@/lib/subscriptions/paid-signup-content";
import {
  deliverOwnerSignupAlerts,
  deliverStudioSignupAlert,
  sweepSignupAlerts,
  type SignupAlertClaim,
  type SignupAlertDeps,
  type SignupAlertMessage,
  type SignupAlertStore,
  type SignupAlertSummary,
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
    async claimDue(limit) {
      const { data, error } = await admin.rpc("claim_due_signup_alerts", { p_limit: limit });
      if (error) throw new Error("signup_alert_store_unavailable");
      return ((data ?? []) as Row[]).map(toClaim);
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
  const admin = createAdminClient();
  return {
    store: signupAlertStore(admin),
    // #1878: a paid signup's studio is announced with the paid wording, whichever path claims it.
    contentFor: paidSignupContentFor(admin),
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

/** At most this many owed alerts per recovery run (the 0413 command caps it at 50 too). */
export const SIGNUP_ALERT_SWEEP_LIMIT = 25;

/** Recovery path: the daily cron sends whatever is still owed, finishing by `deadlineMs`. Awaited; never throws. */
export async function sweepOwedSignupAlerts(deadlineMs?: number): Promise<SignupAlertSummary> {
  try {
    return await sweepSignupAlerts(serverDeps(), SIGNUP_ALERT_SWEEP_LIMIT, { deadlineMs });
  } catch {
    return { claimed: 0, sent: 0, skipped: "store_unavailable" };
  }
}

/** Activation path: an owner invitation was just linked for this signed-in account. */
export function scheduleOwnerSignupAlerts(userId: string): void {
  afterResponse(async () => deliverOwnerSignupAlerts(userId, serverDeps()));
}

/**
 * Paid path (#1878): the studio was just provisioned, or a replay found it provisioned. Awaitable for a webhook or worker.
 *
 * DONE RULE for a caller that keeps its own retry state: the studio's signup email is settled when the result is `sent: 1`, or
 * `claimed: 0` with no `skipped` (already announced by either path, or never owed). Anything else (`skipped` set, or claimed
 * but not sent) is NOT settled: call again later. A final 0413 row (unconfirmed, failed) is never claimed again, so calling
 * again can never send twice.
 */
export async function sendStudioSignupAlert(studioId: string, render?: () => SignupAlertMessage): Promise<SignupAlertSummary> {
  try {
    return await deliverStudioSignupAlert(studioId, serverDeps(), render);
  } catch {
    // The admin client could not be built (missing service key): unavailable, never "already announced".
    return { claimed: 0, sent: 0, skipped: "store_unavailable" };
  }
}
