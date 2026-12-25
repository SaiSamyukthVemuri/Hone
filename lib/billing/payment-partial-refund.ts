import "server-only";
import Stripe from "stripe";
import { dbErrorCode } from "@/lib/logging/error-class";
import { settlePlatformFeeAfterRefund } from "@/lib/billing/platform-fee-settlement";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { getSessionPaymentStripe } from "@/lib/stripe/session-payment-stripe";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { notifyClientOfRefundSafely } from "@/lib/billing/refund-confirmation-email";

const FAILURE_CODE_MAX = 100;
const MODE_MISMATCH_MESSAGE = "This payment's mode does not match the current deployment mode.";
const FAILURE_MESSAGE_SAFE = "Stripe refused this refund.";
const sanitizeFailureCode = (raw: string | null | undefined) => (raw ? (/^[a-z0-9_]{1,100}$/.test(raw) ? raw.slice(0, FAILURE_CODE_MAX) : "unknown") : null);
function logInternal(event: string, detail: unknown) {
  try { console.error(JSON.stringify({ event, detail, timestamp: new Date().toISOString() })); } catch { console.error(event); }
}

// Constraint: the Stripe idempotency key is the refund row id.
async function createStripeRefund(
  stripe: Stripe,
  a: { chargeId: string; amountCents: number; accountId: string | null; idempotencyKey: string; returnPlatformFee: boolean; metadata: Record<string, string> },
): Promise<Stripe.Refund> {
  return stripe.refunds.create(
    { charge: a.chargeId, amount: a.amountCents, ...(a.returnPlatformFee ? { refund_application_fee: true } : {}), metadata: a.metadata },
    { stripeAccount: a.accountId ?? undefined, idempotencyKey: a.idempotencyKey },
  );
}

export function buildPartialRefundIdempotencyKey(refundRowId: string): string {
  return `hone:payment_refund:${refundRowId}`;
}

export type PartialCardRefundOutcome =
  | { outcome: "succeeded" | "failed" | "already_settled" | "unknown" | "blocked"; message: string };

// Constraint: a row with a stored Stripe id is settled by retrieving that refund, never by creating another.
export type PendingRefundRow = { id: string; studioId: string; attemptId: string; amountCents: number; status: string; source: string; requestedAt: string; stripeRefundId: string | null };

// Constraint: Stripe's 24h idempotency window, less a margin.
export const IDEMPOTENCY_SAFE_MS = 23 * 3600 * 1000;

export const DEFINITIVE_REFUND_REFUSAL_CODES: ReadonlySet<string> = new Set(["charge_already_refunded", "amount_too_large", "charge_disputed", "refund_disputed_payment"]);
export function isDefinitiveRefundRefusal(err: unknown): boolean {
  return err instanceof Stripe.errors.StripeError && typeof err.code === "string" && DEFINITIVE_REFUND_REFUSAL_CODES.has(err.code);
}

const chargeIdOf = (c: string | Stripe.Charge | null | undefined) => (typeof c === "string" ? c : c?.id ?? null);

export async function findExistingStripeRefund(
  stripe: Stripe,
  a: { chargeId: string; accountId: string | null; refundRowId: string },
): Promise<Stripe.Refund | null> {
  const list = await stripe.refunds.list({ charge: a.chargeId, limit: 100 }, { stripeAccount: a.accountId ?? undefined });
  if (list.has_more) throw new Error("refund list incomplete");
  return list.data.find((r) => r.metadata?.hone_payment_refund_id === a.refundRowId) ?? null;
}

export async function refundCardPaymentPartial(args: { row: PendingRefundRow; feeReturnedCents: number | null }): Promise<PartialCardRefundOutcome> {
  // Security: everything Stripe is told comes from the owner-read row, never from the browser.
  const admin = createAdminClient();
  const livemode = inferStripeLivemode();
  const row = args.row;
  const UNKNOWN: PartialCardRefundOutcome = { outcome: "unknown", message: "Checking refund status" };
  if (row.source !== "hone") {
    logInternal("payment_partial_refund_blocked", { refundId: row.id, why: "not_hone_source" });
    return { outcome: "blocked", message: "This refund could not be found." };
  }
  if (row.status !== "pending_stripe") return { outcome: "already_settled", message: "This refund was already settled." };
  const { data: attempt, error: attemptError } = await admin
    .from("payment_charge_attempts")
    // Constraint: every column, so a stored platform fee arrives in this one read, before and after 0597.
    .select("*")
    .eq("id", row.attemptId).eq("studio_id", row.studioId).maybeSingle();
  if (attemptError) logInternal("payment_partial_refund_load_failed", { refundId: row.id, dbErrorCode: dbErrorCode(attemptError) });
  if (!attempt || attempt.status !== "succeeded" || !attempt.stripe_charge_id) {
    logInternal("payment_partial_refund_blocked", { refundId: row.id, why: "attempt_not_refundable", status: attempt?.status ?? null, hasChargeId: !!attempt?.stripe_charge_id });
    return { outcome: "blocked", message: "Only a succeeded card payment can be refunded." };
  }
  if (attempt.stripe_livemode !== livemode) {
    logInternal("payment_partial_refund_blocked", { refundId: row.id, why: "mode_mismatch" });
    return { outcome: "blocked", message: MODE_MISMATCH_MESSAGE };
  }
  const chargeId = attempt.stripe_charge_id as string;
  const hasPlatformFee = typeof attempt.platform_fee_cents === "number";
  const accountId = (attempt.stripe_account_id as string | null) ?? null;
  const alert = (event: string, message: string, extra: Record<string, unknown> = {}) =>
    recordOpsAlert({
      severity: "critical", event, message, studioId: row.studioId, clientId: (attempt.client_id as string | null) ?? null,
      route: "lib/billing/payment-partial-refund:refundCardPaymentPartial",
      safeDetails: { payment_refund_id: row.id, attempt_id: attempt.id, stripe_charge_id: chargeId, refund_idempotency_key: buildPartialRefundIdempotencyKey(row.id), ...extra },
    });

  const finish = async (outcome: "succeeded" | "failed", stripeRefundId: string | null, stripeStatus: string | null, code: string | null, fee: number | null) => {
    const { data, error: finErr } = await admin.rpc("finish_payment_refund", {
      p_refund_id: row.id, p_outcome: outcome, p_stripe_refund_id: stripeRefundId, p_stripe_refund_status: stripeStatus,
      p_failure_code: code, p_failure_message_safe: outcome === "failed" ? FAILURE_MESSAGE_SAFE : null, p_platform_fee_returned_cents: fee,
    });
    const r = (Array.isArray(data) ? data[0] : data) as { result?: string } | null;
    return { ok: !finErr && !!r, result: r?.result ?? null };
  };
  const lookup = async (): Promise<{ ok: true; refund: Stripe.Refund | null } | { ok: false }> => {
    try {
      return { ok: true, refund: await findExistingStripeRefund(await getSessionPaymentStripe(row.studioId, "existing_account", { accountId, livemode: attempt.stripe_livemode as boolean }), { chargeId, accountId, refundRowId: row.id }) };
    } catch (err) {
      logInternal("payment_partial_refund_lookup_failed", { refundId: row.id, errorName: err instanceof Error ? err.name : typeof err });
      return { ok: false };
    }
  };
  const settle = async (refund: Stripe.Refund): Promise<PartialCardRefundOutcome> => {
    if (refund.status === "succeeded") {
      const f = await finish("succeeded", refund.id, refund.status, null, args.feeReturnedCents);
      if (f.ok) {
        await notifyClientOfRefundSafely({ studioId: row.studioId, refundId: row.id });
        if (hasPlatformFee) await settlePlatformFeeAfterRefund({ id: attempt.id as string, studioId: row.studioId, clientId: (attempt.client_id as string | null) ?? null });
        return { outcome: f.result === "already_settled" ? "already_settled" : "succeeded", message: "Refund recorded." };
      }
      await alert("payment_refund_partial_succeeded_write_failed", "Stripe returned this partial refund but Hone could not record it. The refund row remains pending_stripe until reconciled.", { stripe_refund_id: refund.id });
      return UNKNOWN;
    }
    if (refund.status === "failed" || refund.status === "canceled") {
      const f = await finish("failed", refund.id, refund.status, sanitizeFailureCode(refund.failure_reason ?? refund.status), null);
      if (f.ok) return { outcome: "failed", message: "Stripe could not complete this refund. Nothing was returned." };
      await alert("payment_refund_partial_failed_write_failed", "Stripe reported this partial refund failed but Hone could not record it. The refund row remains pending_stripe until reconciled.", { stripe_refund_id: refund.id });
      return UNKNOWN;
    }
    return UNKNOWN;
  };

  if (row.stripeRefundId) {
    let refund: Stripe.Refund;
    try {
      refund = await (await getSessionPaymentStripe(row.studioId, "existing_account", { accountId, livemode: attempt.stripe_livemode as boolean })).refunds.retrieve(row.stripeRefundId, undefined, { stripeAccount: accountId ?? undefined });
    } catch (err) {
      logInternal("payment_partial_refund_retrieve_failed", { refundId: row.id, errorName: err instanceof Error ? err.name : typeof err });
      return UNKNOWN;
    }
    if (refund.id !== row.stripeRefundId || chargeIdOf(refund.charge) !== chargeId) {
      logInternal("payment_partial_refund_blocked", { refundId: row.id, why: "stored_refund_mismatch" });
      await alert("payment_refund_partial_stored_refund_mismatch", "The Stripe refund stored for this partial refund names a different refund or charge. Nothing was recorded.", { stripe_refund_id: row.stripeRefundId });
      return UNKNOWN;
    }
    return settle(refund);
  }

  // Constraint: past the idempotency window, look up an existing refund before any create.
  const ageMs = Date.now() - Date.parse(row.requestedAt);
  if (!Number.isFinite(ageMs) || ageMs >= IDEMPOTENCY_SAFE_MS) {
    const found = await lookup();
    if (!found.ok) return UNKNOWN;
    if (found.refund) return settle(found.refund);
  }

  let refund: Stripe.Refund;
  try {
    refund = await createStripeRefund(await getSessionPaymentStripe(row.studioId, "existing_account", { accountId, livemode: attempt.stripe_livemode as boolean }), {
      chargeId, amountCents: row.amountCents, accountId, idempotencyKey: buildPartialRefundIdempotencyKey(row.id),
      returnPlatformFee: hasPlatformFee,
      metadata: {
        hone_payment_refund_id: row.id,
        hone_payment_charge_attempt_id: attempt.id as string,
        hone_studio_id: attempt.studio_id as string,
        hone_charge_reason: String(attempt.charge_reason),
        hone_environment: livemode ? "live" : "test",
      },
    });
  } catch (err) {
    if (isDefinitiveRefundRefusal(err)) {
      const found = await lookup();
      if (!found.ok) return UNKNOWN;
      if (found.refund) return settle(found.refund);
      const code = err instanceof Stripe.errors.StripeError ? err.code : null;
      const f = await finish("failed", null, null, sanitizeFailureCode(code), null);
      return f.ok ? { outcome: "failed", message: "Stripe refused this refund. Nothing was returned." } : UNKNOWN;
    }
    logInternal("payment_partial_refund_unknown_outcome", { refundId: row.id, errorName: err instanceof Error ? err.name : typeof err });
    await alert("payment_refund_partial_stripe_unknown_outcome", "The Stripe call for this partial refund did not return a clear outcome. The refund row remains pending_stripe until reconciled.");
    return UNKNOWN;
  }
  const sent = await admin.rpc("record_refund_sent", { p_refund_id: row.id, p_stripe_refund_id: refund.id });
  if (sent.error) logInternal("payment_partial_refund_record_sent_failed", { refundId: row.id });
  return settle(refund);
}
