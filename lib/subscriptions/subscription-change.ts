import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createBillingStripeClient } from "./billing-client";
import type { PlanKey } from "./plans";

type ChangeBase = { id: string; plan: PlanKey; user: string; attempt: string; subscription: string; customer: string };
export type TierChange = ChangeBase & { target: PlanKey };
export type CancelChange = ChangeBase & { target: "cancel" | "resume" };
export type SubscriptionChange = TierChange | CancelChange;

const isCancelChange = (change: SubscriptionChange): change is CancelChange =>
  change.target === "cancel" || change.target === "resume";

export async function processSubscriptionChange(id: string | null) {
  const db = createAdminClient();
  const claim = await db.rpc("claim_hone_subscription_change", { p_id: id });
  if (claim.error) throw new Error("Billing change unavailable");
  if (!claim.data) return "idle";
  const change: SubscriptionChange = claim.data;
  const client = createBillingStripeClient(process.env);
  if (isCancelChange(change)) {
    // Constraint: Stripe echoes in whole seconds and 0430 refuses an older event, so stamp the second Hone asked in.
    const at = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString();
    const result = await client.applyCancelSchedule(change);
    if (result.outcome === "canceled") {
      const ended = await db.rpc("record_hone_subscription_canceled", {
        p_subscription: change.subscription, p_customer: change.customer,
        p_attempt: change.attempt, p_user: change.user,
      });
      const dropped = ended.error ? ended : await db.rpc("finish_hone_cancel_change", {
        p_id: change.id, p_applied: false, p_cancel_at: null, p_event_at: at,
      });
      if (dropped.error) throw new Error("Billing change awaiting reconciliation");
      return "canceled";
    }
    const final = await db.rpc("finish_hone_cancel_change", {
      p_id: change.id, p_applied: true,
      p_cancel_at: result.cancelAt === null ? null : new Date(result.cancelAt * 1000).toISOString(),
      p_event_at: at,
    });
    if (final.error) throw new Error("Billing change awaiting reconciliation");
    return final.data ? result.outcome : "idle";
  }
  const outcome = await client.applyOwnerChange(change);
  const final = await db.rpc("finish_hone_subscription_change", { p_id: change.id, p_applied: outcome === "applied" });
  if (final.error) throw new Error("Billing change awaiting reconciliation");
  return final.data ? outcome : "idle";
}
