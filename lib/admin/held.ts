import "server-only";
import { logAdminAction } from "@/lib/audit/admin-actions";
import type { Admin, Operator } from "@/lib/commercial/server";
import { fetchAllRows } from "@/lib/export/paginate";
import { dbErrorCode } from "@/lib/logging/error-class";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { isBillingLive } from "@/lib/subscriptions/billing-mode";
import { resolveHeldSignup, type HeldDeps, type HeldOptions } from "@/lib/subscriptions/held-purchase.mjs";
import type { HeldPurchase } from "./console-reads";
import type { HeldAnswer, HeldChoice } from "./held-choices";

const AUDIT = { targetType: "held_purchase", action: "held_purchase_settled" } as const;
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

export type UnfinishedHeld = { attempt: string; name: string; studioId: string | null; since: string };
type AuditRow = { id: string; target_id: string | null; studio_id: string | null; outcome: string; metadata: Record<string, unknown> | null; created_at: string };

// Constraint: a settled payment leaves the hold list, so only the audit list still knows of a failed last step.
export async function readUnfinishedHeld(admin: Admin, held: HeldPurchase[] | null): Promise<UnfinishedHeld[] | null> {
  const { data, error } = await fetchAllRows<AuditRow>(async (from, to) => await admin.from("admin_action_events").select("id, target_id, studio_id, outcome, metadata, created_at")
    .eq("target_type", AUDIT.targetType).eq("action", AUDIT.action).order("created_at", { ascending: false }).order("id").range(from, to), { rowKey: (row) => row.id });
  if (error || !data || !held) return null;
  const seen = new Set(held.map((one) => one.id)), list: UnfinishedHeld[] = [];
  for (const { target_id: attempt, studio_id: studioId, outcome, metadata, created_at: since } of data) {
    if (!attempt || seen.has(attempt)) continue;
    seen.add(attempt);
    if (metadata?.choice === "release" || (outcome !== "started" && metadata?.unfinished !== true)) continue;
    list.push({ attempt, name: typeof metadata?.name === "string" ? metadata.name : "Name unknown", studioId, since });
  }
  return list;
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

export async function settleHeld(operator: Operator, input: { attempt: string; choice: HeldChoice | "record"; studio: string | null; subscription: string | null; reason: string; name?: string }): Promise<HeldAnswer> {
  const { attempt, choice, studio, reason, name } = input;
  const note = (outcome: "started" | "succeeded" | "failed", rest: { answer?: string; unfinished?: boolean } = {}) => logAdminAction({
    ...AUDIT, actorUserId: operator.id, actorEmail: operator.email, targetId: attempt, studioId: studio,
    outcome, metadata: { choice, reason, name, ...rest },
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
  await note(recorded ? "succeeded" : "failed", {
    answer: result ? [result.outcome, result.reconcile].filter(Boolean).join(" ") : seen.outcome ?? "no_answer",
    unfinished: !recorded && Boolean(settled || choice === "record" || !result),
  });
  return answer;
}
