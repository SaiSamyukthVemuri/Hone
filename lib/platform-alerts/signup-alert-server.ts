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
    contentFor: paidSignupContentFor(admin),
    transport: getResendTransport() as unknown as SignupAlertDeps["transport"],
    env: process.env,
    from: FROM_ADDRESS,
  };
}

function afterResponse(work: () => Promise<unknown>): void {
  const run = () => work().catch(() => undefined);
  try {
    after(run);
  } catch {
    void run();
  }
}

export const SIGNUP_ALERT_SWEEP_LIMIT = 25;

export async function sweepOwedSignupAlerts(deadlineMs?: number): Promise<SignupAlertSummary> {
  try {
    return await sweepSignupAlerts(serverDeps(), SIGNUP_ALERT_SWEEP_LIMIT, { deadlineMs });
  } catch {
    return { claimed: 0, sent: 0, skipped: "store_unavailable" };
  }
}

export function scheduleOwnerSignupAlerts(userId: string): void {
  afterResponse(async () => deliverOwnerSignupAlerts(userId, serverDeps()));
}

export async function sendStudioSignupAlert(studioId: string, render?: () => SignupAlertMessage): Promise<SignupAlertSummary> {
  try {
    return await deliverStudioSignupAlert(studioId, serverDeps(), render);
  } catch {
    return { claimed: 0, sent: 0, skipped: "store_unavailable" };
  }
}
