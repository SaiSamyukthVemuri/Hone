import "server-only";
import Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getSessionPaymentStripe } from "@/lib/stripe/session-payment-stripe";
import { recordOpsAlertDurably } from "@/lib/ops/alerts";
import { FAILURE_MESSAGE_SAFE, sanitizeFailureCode } from "@/lib/billing/payment-partial-refund";

// Constraint: retrieve the refund the event names, never create; record Stripe's current state.

export const SETTLE_ROUTE = "app/api/stripe/webhook";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ATTEMPT_FIELDS = "id, studio_id, status, stripe_charge_id, stripe_account_id, stripe_livemode";

export type RefundEventSettleResult = "not_hone" | "already_settled" | "pending" | "succeeded" | "failed" | "refused";

export class RefundEventSettleDeferredError extends Error {
  constructor() {
    super("stripe_webhook_refund_settle_deferred");
    this.name = "RefundEventSettleDeferredError";
  }
}

type RefundRow = { id: string; studio_id: string; attempt_id: string | null; amount_cents: number; currency: string; status: string; source: string; legacy: boolean; stripe_refund_id: string | null };
type AttemptRow = { id: string; studio_id: string; status: string; stripe_charge_id: string | null; stripe_account_id: string | null; stripe_livemode: boolean };

const idOf = (v: string | { id: string } | null | undefined) => (typeof v === "string" ? v : v?.id ?? null);

async function refuse(event: Stripe.Event, attemptId: string, refundId: string, rowId: string | null, why: string): Promise<RefundEventSettleResult> {
  const kept = await recordOpsAlertDurably({
    severity: "critical", event: "payment_refund_event_settle_refused",
    message: "A signed refund event named a Hone card refund but did not match it. Nothing was recorded.",
    stripeEventId: event.id, route: SETTLE_ROUTE,
    safeDetails: { attempt_id: attemptId, stripe_refund_id: refundId, payment_refund_id: rowId, refusal: why },
  });
  if (kept !== true) throw new RefundEventSettleDeferredError();
  return "refused";
}

// Constraint: service_role holds no privilege on payment_refunds (0393); 0457's service-role-only function is the read, and never returns free text.
async function readRow(honeId: string | null, stripeRefundId: string): Promise<RefundRow | null> {
  const { data, error } = await createAdminClient().rpc("read_payment_refund_for_event", { p_refund_id: honeId, p_stripe_refund_id: honeId ? null : stripeRefundId });
  if (error || !Array.isArray(data) || data.length > 1) throw new RefundEventSettleDeferredError();
  return (data[0] as RefundRow | undefined) ?? null;
}

export async function settleHoneRefundFromEvent(args: { attemptId: string; event: Stripe.Event; refund: Stripe.Refund }): Promise<RefundEventSettleResult> {
  const { attemptId, event, refund } = args;
  const meta = refund.metadata?.hone_payment_refund_id;
  const hasMeta = typeof meta === "string" && meta.length > 0;
  if (hasMeta && !UUID.test(meta)) return refuse(event, attemptId, refund.id, null, "metadata_not_a_refund_row");
  const row = await readRow(hasMeta ? meta : null, refund.id);
  if (!row) return hasMeta ? refuse(event, attemptId, refund.id, meta, "unknown_refund_row") : "not_hone";
  if (row.attempt_id !== attemptId || row.legacy || row.source !== "hone") return refuse(event, attemptId, refund.id, row.id, "row_not_this_payment");
  if (row.status !== "pending_stripe") return "already_settled";
  if (row.stripe_refund_id !== null && row.stripe_refund_id !== refund.id) return refuse(event, attemptId, refund.id, row.id, "stored_refund_mismatch");

  const admin = createAdminClient();
  const { data: attemptData, error: attemptErr } = await admin.from("payment_charge_attempts").select(ATTEMPT_FIELDS)
    .eq("id", attemptId).eq("studio_id", row.studio_id).maybeSingle();
  if (attemptErr) throw new RefundEventSettleDeferredError();
  const attempt = attemptData as AttemptRow | null;
  if (!attempt || attempt.status !== "succeeded" || !attempt.stripe_charge_id) return refuse(event, attemptId, refund.id, row.id, "attempt_not_refundable");
  if (attempt.stripe_livemode !== event.livemode) return refuse(event, attemptId, refund.id, row.id, "mode_mismatch");
  if (typeof event.account === "string" && event.account !== attempt.stripe_account_id) return refuse(event, attemptId, refund.id, row.id, "account_mismatch");

  let current: Stripe.Refund;
  try {
    const stripe = await getSessionPaymentStripe(row.studio_id, "existing_account", { accountId: attempt.stripe_account_id, livemode: attempt.stripe_livemode });
    current = await stripe.refunds.retrieve(refund.id, undefined, { stripeAccount: attempt.stripe_account_id ?? undefined });
  } catch (err) {
    if (err instanceof Stripe.errors.StripeError && err.code === "resource_missing") return refuse(event, attemptId, refund.id, row.id, "unknown_refund_id");
    throw new RefundEventSettleDeferredError();
  }
  if (current.id !== refund.id || idOf(current.charge) !== attempt.stripe_charge_id) return refuse(event, attemptId, refund.id, row.id, "charge_mismatch");
  if (current.amount !== row.amount_cents || current.currency !== row.currency) return refuse(event, attemptId, refund.id, row.id, "amount_mismatch");
  if (current.metadata?.hone_payment_refund_id !== row.id) return refuse(event, attemptId, refund.id, row.id, "metadata_mismatch");

  if (row.stripe_refund_id === null) {
    const sent = await admin.rpc("record_refund_sent", { p_refund_id: row.id, p_stripe_refund_id: current.id });
    const r = (Array.isArray(sent.data) ? sent.data[0] : sent.data) as { result?: string } | null;
    if (sent.error || !r?.result) throw new RefundEventSettleDeferredError();
    if (r.result === "already_settled") return "already_settled";
    if (r.result !== "recorded" && r.result !== "already_recorded") return refuse(event, attemptId, refund.id, row.id, `record_sent_${r.result === "conflict" ? "conflict" : "refused"}`);
  }

  const outcome = current.status === "succeeded" ? "succeeded" : current.status === "failed" || current.status === "canceled" ? "failed" : null;
  if (!outcome) return "pending";
  const fin = await admin.rpc("finish_payment_refund", {
    p_refund_id: row.id, p_outcome: outcome, p_stripe_refund_id: current.id, p_stripe_refund_status: current.status,
    p_failure_code: outcome === "failed" ? sanitizeFailureCode(current.failure_reason ?? current.status) : null,
    p_failure_message_safe: outcome === "failed" ? FAILURE_MESSAGE_SAFE : null, p_platform_fee_returned_cents: null,
  });
  const f = (Array.isArray(fin.data) ? fin.data[0] : fin.data) as { result?: string } | null;
  if (fin.error || !f?.result) throw new RefundEventSettleDeferredError();
  if (f.result === "already_settled") return "already_settled";
  if (f.result !== outcome) return refuse(event, attemptId, refund.id, row.id, "finish_refused");
  return outcome;
}
