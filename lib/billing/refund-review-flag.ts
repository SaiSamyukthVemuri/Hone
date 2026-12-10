import "server-only";
import type Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { recordOpsAlertDurably } from "@/lib/ops/alerts";
import { webhookStripe } from "@/lib/stripe/webhook-platform";
import { settleHoneRefundFromEvent } from "@/lib/billing/payment-refund-event-settle";

export const REFUND_REVIEW_ALERT_ROUTE = "app/api/stripe/webhook";
export const FLAG_NO_ROW_REASONS = ["list_incomplete", "refund_evidence_refused"] as const;
export type RefundReviewFailClosedReason = (typeof FLAG_NO_ROW_REASONS)[number] | "unplaceable_refund";
const ALERT_EVENT: Record<RefundReviewFailClosedReason, string> = {
  list_incomplete: "billed_refund_list_incomplete",
  refund_evidence_refused: "billed_refund_evidence_refused",
  unplaceable_refund: "billed_refund_unplaceable",
};
export class RefundReviewUnrecordedError extends Error {
  constructor() {
    super("stripe_webhook_refund_review_unrecorded");
    this.name = "RefundReviewUnrecordedError";
  }
}

export type BilledRefundFlagOutcome =
  | { kind: "not_billed" }
  | { kind: "billed"; failClosed: RefundReviewFailClosedReason | null };

type FlagArgs = {
  attemptId: string; refundId: string | null; status: string | null; amountCents: number | null; currency: string | null;
  eventId: string; eventCreated: number; reason: "partial_dashboard_refund" | (typeof FLAG_NO_ROW_REASONS)[number]; honeRefundId: string | null;
};

async function callFlag(a: FlagArgs): Promise<string> {
  const { data, error } = await createAdminClient().rpc("flag_payment_refund_review", {
    p_attempt_id: a.attemptId, p_stripe_refund_id: a.refundId, p_stripe_refund_status: a.status, p_amount_cents: a.amountCents, p_currency: a.currency,
    p_event_id: a.eventId, p_event_created: a.eventCreated, p_reason_code: a.reason, p_hone_refund_id: a.honeRefundId,
  });
  const r = (Array.isArray(data) ? data[0] : data) as { result?: string } | null;
  if (error || !r?.result) throw new RefundReviewUnrecordedError();
  return r.result;
}
const PLACED = new Set(["flagged", "known", "already_flagged", "auto_closed", "covered", "ignored"]);
const MAY_BE_HONE_OWN = new Set(["known", "ignored"]);
async function settleIfHoneOwn(result: string, attemptId: string, event: Stripe.Event, refund: Stripe.Refund): Promise<void> {
  if (MAY_BE_HONE_OWN.has(result)) await settleHoneRefundFromEvent({ attemptId, event, refund });
}
const refundArgs = (attemptId: string, event: Stripe.Event, r: Stripe.Refund): FlagArgs => ({
  attemptId, refundId: r.id, status: r.status ?? null, amountCents: r.amount, currency: r.currency ?? null, eventId: event.id, eventCreated: event.created,
  reason: "partial_dashboard_refund", honeRefundId: r.metadata?.hone_payment_refund_id ?? null,
});

export const FETCHED_REFUNDS_CAP = 100;
export type ChargeRefundsFetcher = (chargeId: string, accountId: string) => Promise<Stripe.ApiList<Stripe.Refund>>;
async function fetchChargeRefunds(chargeId: string, accountId: string): Promise<Stripe.ApiList<Stripe.Refund>> {
  const stripe = webhookStripe();
  return stripe.refunds.list({ charge: chargeId, limit: FETCHED_REFUNDS_CAP }, { stripeAccount: accountId });
}

export function refundListOmitted(charge: Stripe.Charge): boolean {
  return charge.refunds === undefined || charge.refunds === null;
}

async function completeRefundList(event: Stripe.Event, charge: Stripe.Charge, fetcher: ChargeRefundsFetcher): Promise<Stripe.ApiList<Stripe.Refund> | null> {
  if (!refundListOmitted(charge)) return charge.refunds as Stripe.ApiList<Stripe.Refund>;
  if (typeof event.account !== "string" || !event.account) return null;
  let fetched: Stripe.ApiList<Stripe.Refund>;
  try {
    fetched = await fetcher(charge.id, event.account);
  } catch {
    throw new RefundReviewUnrecordedError();
  }
  const chargeOf = (r: Stripe.Refund) => typeof r.charge === "string" ? r.charge : r.charge?.id ?? null;
  if (!fetched || fetched.object !== "list" || fetched.has_more !== false || !Array.isArray(fetched.data)
      || fetched.data.some((r) => r?.object !== "refund" || chargeOf(r) !== charge.id)) return null;
  return fetched;
}

export async function flagChargeRefunds(attemptId: string, event: Stripe.Event, charge: Stripe.Charge, fetcher: ChargeRefundsFetcher = fetchChargeRefunds): Promise<BilledRefundFlagOutcome> {
  const list = await completeRefundList(event, charge, fetcher);
  if (!list || list.object !== "list" || list.has_more !== false || !Array.isArray(list.data)) {
    return noRow(attemptId, event, "list_incomplete");
  }
  let failClosed: RefundReviewFailClosedReason | null = null;
  for (const r of list.data) {
    const result = await callFlag(refundArgs(attemptId, event, r));
    if (result === "not_billed") return { kind: "not_billed" };
    if (!PLACED.has(result)) failClosed = "unplaceable_refund";
    await settleIfHoneOwn(result, attemptId, event, r);
  }
  return { kind: "billed", failClosed };
}

export async function flagStandaloneRefund(attemptId: string, event: Stripe.Event, refund: Stripe.Refund): Promise<BilledRefundFlagOutcome> {
  const result = await callFlag(refundArgs(attemptId, event, refund));
  if (result === "not_billed") return { kind: "not_billed" };
  await settleIfHoneOwn(result, attemptId, event, refund);
  return { kind: "billed", failClosed: PLACED.has(result) ? null : "unplaceable_refund" };
}

export async function noRow(attemptId: string, event: Stripe.Event, reason: (typeof FLAG_NO_ROW_REASONS)[number]): Promise<BilledRefundFlagOutcome> {
  const result = await callFlag({ attemptId, refundId: null, status: null, amountCents: null, currency: null, eventId: event.id, eventCreated: event.created, reason, honeRefundId: null });
  if (result === "not_billed") return { kind: "not_billed" };
  return { kind: "billed", failClosed: result === "billed" ? reason : "unplaceable_refund" };
}

export async function billedForRefusal(attemptId: string, event: Stripe.Event): Promise<"billed" | "not_billed"> {
  const r = await noRow(attemptId, event, "refund_evidence_refused");
  return r.kind === "billed" ? "billed" : "not_billed";
}

export async function recordBilledRefundOperatorAlert(attemptId: string, event: Stripe.Event, reason: RefundReviewFailClosedReason): Promise<void> {
  const kept = await recordOpsAlertDurably({
    severity: "critical", event: ALERT_EVENT[reason],
    message: "A refund on a split-payment card payment could not be placed in the ledger. No payment row was changed.",
    stripeEventId: event.id, route: REFUND_REVIEW_ALERT_ROUTE,
    safeDetails: { attempt_id: attemptId, reason },
  });
  if (kept !== true) throw new RefundReviewUnrecordedError();
}
