import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createBillingStripeClient } from "./billing-client";
import type { PlanKey } from "./plans";

type ChangeBase = { id: string; plan: PlanKey; user: string; attempt: string; subscription: string; customer: string };
export type TierChange = ChangeBase & { target: PlanKey };
/** Sam (6 Dec, #1878): cancel at the end of the paid period, or undo that before it ends. Migration 0430. */
export type CancelChange = ChangeBase & { target: "cancel" | "resume" };
export type SubscriptionChange = TierChange | CancelChange;

const isCancelChange = (change: SubscriptionChange): change is CancelChange =>
  change.target === "cancel" || change.target === "resume";

// Persisted owner intent makes an interrupted or repeated request recoverable.
export async function processSubscriptionChange(id: string | null) {
  const db = createAdminClient();
  const claim = await db.rpc("claim_hone_subscription_change", { p_id: id });
  if (claim.error) throw new Error("Billing change unavailable");
  if (!claim.data) return "idle";
  const change: SubscriptionChange = claim.data;
  const client = createBillingStripeClient(process.env);
  if (isCancelChange(change)) {
    const result = await client.applyCancelSchedule(change);
    const at = new Date().toISOString();
    if (result.outcome === "canceled") {
      // The subscription already ended: record that (0389), and drop a request that has nothing left to change.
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
    // What Stripe now holds: the paid-through date while scheduled, none after an undo. Never stamps canceled_at (0430):
    // the subscription's actual end does, and only that starts the lock.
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
