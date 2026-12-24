import "server-only";
import { logAdminAction } from "@/lib/audit/admin-actions";
import type { Admin, Operator } from "@/lib/commercial/server";
import { dbErrorCode } from "@/lib/logging/error-class";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { isBillingLive } from "@/lib/subscriptions/billing-mode";
import { resolveHeldSignup, type HeldDeps, type HeldOptions } from "@/lib/subscriptions/held-purchase.mjs";
import type { HeldPurchase } from "./console-reads";
import type { HeldAnswer, HeldChoice } from "./held-choices";

const ACTION = { link: "bind", new: "new_studio", release: "release" } as const;
const SETTLED: Record<string, "linked" | "opened" | "released"> = { bound_existing: "linked", provisioned: "opened", released: "released" };
const REFUSED: Record<string, "not_found_at_stripe" | "already_canceled" | "still_running" | "not_given_back"> = {
  subscription_mismatch: "not_found_at_stripe", subscription_canceled: "already_canceled",
  subscription_not_canceled: "still_running", payment_not_refunded: "not_given_back",
};

// Constraint: this only shortens the list to choose from; the database decides if a studio may be linked.
export async function studiosToLink(admin: Admin, held: HeldPurchase): Promise<string[] | null> {
  if (held.targetStudioId) return [held.targetStudioId];
  const email = held.ownerEmail.replace(/[\\%_]/g, "\\$&");
  const [owned, invited] = await Promise.all([
    admin.from("practitioners").select("studio_id").eq("role", "owner").eq("active", true).ilike("email", email).limit(50),
    admin.from("pending_invitations").select("studio_id").eq("role", "owner").eq("status", "pending").eq("operator_origin", true).ilike("email", email).limit(50),
  ]);
  if (owned.error || invited.error) return null;
  return [...new Set([...owned.data, ...invited.data].map((row) => row.studio_id as string))];
}

function depsFor(admin: Admin, resolved: (outcome: string) => void): HeldDeps {
  const billing = createBillingStripeClient(process.env);
  const answered = ({ data, error }: { data: unknown; error: unknown }) => {
    if (error) throw new Error(`db_error:${dbErrorCode(error)}`);
    return data;
  };
  return {
    live: isBillingLive(process.env),
    resolve: async (args) => {
      const outcome = String(answered(await admin.rpc("resolve_held_hone_signup", args)));
      resolved(outcome);
      return outcome;
    },
    readReleasePayments: billing.releasePayments,
    recordCancellation: async (args) => answered(await admin.rpc("record_hone_subscription_canceled", args)) === true,
    recordSchedule: async (args) => answered(await admin.rpc("record_hone_cancel_schedule", args)) === true,
    retrieveSubscription: billing.retrieveSubscription,
    findSubscription: billing.subscriptionsOfAttempt,
    now: () => new Date().toISOString(),
  };
}

export async function settleHeld(operator: Operator, input: { attempt: string; choice: HeldChoice | "record"; studio: string | null; subscription: string | null; reason: string }): Promise<HeldAnswer> {
  const { attempt, choice, studio, reason } = input;
  const note = (outcome: "started" | "succeeded" | "failed", answer?: string) => logAdminAction({
    actorUserId: operator.id, actorEmail: operator.email, targetType: "held_purchase", targetId: attempt, studioId: studio,
    action: "held_purchase_settled", outcome, metadata: { choice, reason, answer },
  });
  if (!(await note("started"))) return { status: "unread" };
  const seen: { outcome?: string } = {};
  const opts: HeldOptions = choice === "record" ? { attempt, action: null, studio: null, actor: null, reconcileOnly: true }
    : { attempt, action: ACTION[choice], studio, actor: operator.email, ...(choice === "release" || !input.subscription ? {} : { subscription: input.subscription }) };
  const result = await resolveHeldSignup(opts, depsFor(operator.admin, (said) => { seen.outcome = said; })).catch((error: unknown) => {
    console.error(JSON.stringify({ event: "held_purchase_settle_failed", code: dbErrorCode(error), settled: seen.outcome ?? null, timestamp: new Date().toISOString() }));
    return null;
  });
  const settled = seen.outcome === undefined ? undefined : SETTLED[seen.outcome];
  const recorded = result?.exitCode === 0;
  const answer: HeldAnswer = settled ? { status: settled, recorded }
    : choice === "record" && result?.reconcile ? { status: "recorded", recorded }
    : result ? { status: REFUSED[result.outcome] ?? "refused" } : { status: "unread" };
  await note(settled || recorded ? "succeeded" : "failed", result ? [result.outcome, result.reconcile].filter(Boolean).join(" ") : seen.outcome ?? "no_answer");
  return answer;
}
