import "server-only";
import { expireStalePreparedCharges, isPreparedChargeExpired, PREPARED_CHARGE_EXPIRED_MESSAGE } from "@/lib/billing/prepared-charge-expiry";
import { CARD_GUARD_UNAVAILABLE_ERROR, CARD_MONEY_ELSEWHERE_ERROR, checkAppointmentCardMoney } from "@/lib/billing/appointment-card-guard";
import Stripe from "stripe";
import { canCarryPlatformFee, computePlatformFeeCents, needsPlatformFee, PLATFORM_FEE_BPS, platformFeeNotInstalled, platformFeeOn, withinPlatformFeeReadLimit } from "@/lib/billing/platform-fee";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { liveChargeReasonBlockMessage } from "@/lib/billing/live-charge-reason-allowlist";
import { loadManualFeeExecuteHold } from "@/lib/billing/manual-fee-studio-setting";
import { oneFeeExecuteVerdict } from "@/lib/billing/manual-fee-execute-guard";
import { getSessionPaymentStripe } from "@/lib/stripe/session-payment-stripe";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { isDefinitiveChargeRefusal } from "@/lib/billing/stripe-error-outcome";
import { STRIPE_NO_INTENT_CREATED } from "@/lib/billing/manual-fee-attempt-state";
import { getChargeReadyCardAuthorizationStatus } from "@/lib/consent/current-card-authorization";
import { buildChargeDescription } from "@/lib/billing/charge-description";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { accountCountryChargeable, accountCountryVerdict, parsePaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import {
  compareProviderMoney,
  providerMoneyMismatchDetails,
} from "@/lib/billing/provider-money-facts";
import { dbErrorCode, thrownErrorClass, stripeErrorFields } from "@/lib/logging/error-class";

const RECONCILIATION_WINDOW_MINUTES = 60;
const FAILURE_MESSAGE_MAX = 1000;
const FAILURE_CODE_MAX = 100;
const LIVE_MODE_BLOCKED_MESSAGE =
  "This payment's mode does not match the current deployment mode.";
const STRIPE_UNAVAILABLE_MESSAGE =
  "Payments are temporarily unavailable. This press sent nothing. Refresh the page to see the attempt's current status, or contact Hone support.";
const NEEDS_MANUAL_REVIEW_MESSAGE =
  "This charge is pending and needs manual review before retrying.";
const SUCCESS_NOT_PERSISTED_MESSAGE =
  "Stripe reported the payment as succeeded, but Hone could not confirm the local payment record. Review the payment in Stripe and Hone before retrying.";
const GENERIC_LINEAGE_MISMATCH_MESSAGE =
  "Card or studio details no longer match this session payment. Refresh and try again.";
const AUTHENTICATION_REQUIRED_MESSAGE =
  "The saved card requires customer authentication and could not be charged off-session.";

function buildIdempotencyKey(attemptId: string, chargeReason: string): string {
  if (chargeReason === "session_payment") {
    return `hone:session_payment:${attemptId}:v1`;
  }
  return `hone:${chargeReason}:${attemptId}:v1`;
}

function logInternal(event: string, detail: unknown) {
  try {
    console.error(
      JSON.stringify({
        event,
        detail,
        timestamp: new Date().toISOString(),
      }),
    );
  } catch {
    console.error(event, detail);
  }
}

function sanitizeFailureCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return raw.slice(0, FAILURE_CODE_MAX);
}

function sanitizeFailureMessage(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  return raw.replace(/\s+/g, " ").trim().slice(0, FAILURE_MESSAGE_MAX);
}

export type SessionPaymentChargeResult =
  | {
      ok: true;
      outcome: "succeeded";
      stripePaymentIntentId: string;
      stripeChargeId: string | null;
      committedNow: boolean;
      concurrentlyReconciled?: boolean;
    }
  | {
      ok: false;
      outcome:
        | "failed"
        | "needs_manual_review"
        | "blocked"
        | "live_mode_blocked"
        | "lineage_mismatch"
        | "authorization_not_current"
        | "not_found"
        | "not_authorized";
      message: string;
      blockingReasons?: string[];
      failureCode?: string | null;
      stripePaymentIntentId?: string;
      attemptId?: string;
    };

const SETTLED_EXTERNALLY_MESSAGE =
  "This appointment already has a recorded outcome (paid another way, or waived), so no card charge was made. The studio owner can correct that record if a card charge is the right thing.";

type ClaimRow = {
  result: string;
  attempt_id: string | null;
  studio_id: string | null;
  client_id: string | null;
  session_id: string | null;
  appointment_id: string | null;
  charge_reason: string | null;
  amount_cents: number | null;
  currency: string | null;
  client_payment_method_id: string | null;
  card_authorization_signature_id: string | null;
  stripe_account_id: string | null;
  stripe_customer_id: string | null;
  stripe_payment_method_id: string | null;
  stripe_payment_intent_id: string | null;
  stripe_idempotency_key: string | null;
  status_before_claim: string | null;
  updated_at: string | null;
  platform_fee_cents?: number | null;
  platform_fee_exemption_id?: string | null;
};

type CardRow = {
  id: string;
  studio_id: string;
  client_id: string;
  status: string;
  removed_at: string | null;
  stripe_livemode: boolean;
  stripe_account_id: string;
  stripe_customer_id: string;
  stripe_payment_method_id: string;
  card_authorization_signature_id: string | null;
};

// Constraint: a charge prepared before its card was replaced keeps that stored card (Sam, #2301).
function preparedBeforeReplacement(card: CardRow, attemptCreatedAt: string | null): boolean {
  if (card.status !== "removed" || !card.removed_at || !attemptCreatedAt) return false;
  const preparedAt = Date.parse(attemptCreatedAt);
  const replacedAt = Date.parse(card.removed_at);
  return Number.isFinite(preparedAt) && Number.isFinite(replacedAt) && preparedAt < replacedAt;
}

async function replacedCardStillAttached(sender: Stripe, card: CardRow): Promise<boolean> {
  try {
    const pm = await sender.paymentMethods.retrieve(card.stripe_payment_method_id, {}, { stripeAccount: card.stripe_account_id });
    const customer = typeof pm.customer === "string" ? pm.customer : pm.customer?.id ?? null;
    return customer === card.stripe_customer_id;
  } catch {
    return false;
  }
}

async function loadCardAndVerifyLineage(args: {
  studioId: string;
  clientId: string;
  clientPaymentMethodId: string;
  expectedSignatureId: string;
  expectedStripeAccountId: string;
  expectedStripeCustomerId: string;
  expectedStripePaymentMethodId: string;
  attemptCreatedAt: string | null;
  requireAccountReady: boolean;
}): Promise<
  | { ok: true; card: CardRow }
  | { ok: false; reasons: string[] }
> {
  const admin = createAdminClient();
  const reasons: string[] = [];
  const livemode = inferStripeLivemode();

  const { data: cardRow } = await admin
    .from("client_payment_methods")
    .select(
      "id, studio_id, client_id, status, removed_at, stripe_livemode, stripe_account_id, stripe_customer_id, stripe_payment_method_id, card_authorization_signature_id",
    )
    .eq("id", args.clientPaymentMethodId)
    .maybeSingle();
  const card = cardRow as CardRow | null;
  if (!card) {
    reasons.push("Card on file is missing.");
  } else {
    if (card.studio_id !== args.studioId) {
      reasons.push("Card on file does not belong to this studio.");
    }
    if (card.client_id !== args.clientId) {
      reasons.push("Card on file does not belong to this client.");
    }
    if (card.status !== "active" && !preparedBeforeReplacement(card, args.attemptCreatedAt)) {
      reasons.push("Card on file is not active.");
    }
    if (card.stripe_livemode !== livemode) {
      reasons.push("Card on file mode does not match the deployment mode.");
    }
    if (!card.stripe_account_id) {
      reasons.push("Card on file has no connected account.");
    }
    if (!card.stripe_customer_id) {
      reasons.push("Card on file has no Stripe customer.");
    }
    if (!card.stripe_payment_method_id) {
      reasons.push("Card on file has no Stripe payment method.");
    }
    if (
      card.card_authorization_signature_id !== args.expectedSignatureId
    ) {
      reasons.push(
        "Card authorization signature has changed since the session payment was prepared.",
      );
    }
    if (card.stripe_account_id !== args.expectedStripeAccountId) {
      reasons.push(
        "Stripe connected account on the card no longer matches the prepared attempt.",
      );
    }
    if (card.stripe_customer_id !== args.expectedStripeCustomerId) {
      reasons.push(
        "Stripe customer on the card no longer matches the prepared attempt.",
      );
    }
    if (card.stripe_payment_method_id !== args.expectedStripePaymentMethodId) {
      reasons.push(
        "Stripe payment method on the card no longer matches the prepared attempt.",
      );
    }
  }

  if (card) {
    const { data: settings } = await admin
      .from("studio_payment_settings")
      .select("stripe_account_id, stripe_livemode, stripe_account_status, stripe_charges_enabled")
      .eq("studio_id", args.studioId)
      .eq("stripe_livemode", livemode)
      .maybeSingle();
    if (!settings) {
      reasons.push("Studio payment settings are missing.");
    } else {
      if (args.requireAccountReady && (settings.stripe_account_status !== "enabled" || settings.stripe_charges_enabled !== true)) {
        reasons.push("The studio's Stripe account is not ready to take charges.");
      }
      if (settings.stripe_account_id !== card.stripe_account_id) {
        reasons.push(
          "Studio is now connected to a different Stripe account.",
        );
      }
      if (settings.stripe_livemode !== livemode) {
        reasons.push(
          "Studio payment settings mode does not match the deployment mode.",
        );
      }
    }

    const { data: customer } = await admin
      .from("client_stripe_customers")
      .select("stripe_customer_id")
      .eq("studio_id", args.studioId)
      .eq("client_id", args.clientId)
      .eq("stripe_account_id", card.stripe_account_id)
      .eq("stripe_livemode", livemode)
      .maybeSingle();
    if (!customer) {
      reasons.push("Stripe customer mapping is missing.");
    } else if (customer.stripe_customer_id !== card.stripe_customer_id) {
      reasons.push("Stripe customer mapping does not match the card.");
    }
  }

  if (reasons.length > 0) {
    return { ok: false, reasons };
  }
  return { ok: true, card: card! };
}

type SuccessPersistenceResult =
  | { persisted: true; by: "this_invocation" }
  | { persisted: true; by: "concurrent_writer" }
  | { persisted: false; reason: "db_error" | "zero_rows" | "provider_money_mismatch" };

// Constraint: report success only if the outcome was durably persisted.
async function classifyZeroRowSuccessWrite(args: {
  attemptId: string;
  studioId: string;
  clientId: string;
  pi: Stripe.PaymentIntent;
  expectedChargeReason: string | null;
  expectedLatestChargeId: string | null;
}): Promise<
  | { benign: true; row: ZeroRowRecheckRow }
  | { benign: false; why: string; observedStatus: string | null }
> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("payment_charge_attempts")
    .select(
      "id, studio_id, client_id, status, charge_reason, amount_cents, currency, " +
        "stripe_livemode, stripe_payment_intent_id, stripe_charge_id, " +
        "cancelled_at, refund_status",
    )
    .eq("id", args.attemptId)
    .maybeSingle();

  if (error) {
    return { benign: false, why: `recheck_read_error:${error.code ?? "unknown"}`, observedStatus: null };
  }
  if (!data) {
    return { benign: false, why: "recheck_row_missing", observedStatus: null };
  }
  const row = data as unknown as ZeroRowRecheckRow;

  const checks: ReadonlyArray<readonly [boolean, string]> = [
    [row.id === args.attemptId, "attempt_id_mismatch"],
    [row.status === "succeeded", "status_not_succeeded"],
    [row.studio_id === args.studioId, "studio_mismatch"],
    [row.client_id === args.clientId, "client_mismatch"],
    [row.stripe_payment_intent_id === args.pi.id, "payment_intent_mismatch"],
    [row.stripe_livemode === args.pi.livemode, "livemode_mismatch"],
    [row.amount_cents === args.pi.amount, "amount_mismatch"],
    [
      (row.currency ?? "").toLowerCase() === (args.pi.currency ?? "").toLowerCase(),
      "currency_mismatch",
    ],
    [row.charge_reason === args.expectedChargeReason, "charge_reason_mismatch"],
    [row.cancelled_at === null, "row_cancelled"],
    [row.refund_status === null, "refund_in_progress_or_done"],
    [
      row.stripe_charge_id === null
        ? true
        : args.expectedLatestChargeId !== null &&
          row.stripe_charge_id === args.expectedLatestChargeId,
      "charge_id_mismatch",
    ],
  ];
  for (const [ok, why] of checks) {
    if (!ok) return { benign: false, why, observedStatus: row.status };
  }
  return { benign: true, row };
}

type ZeroRowRecheckRow = {
  id: string;
  studio_id: string;
  client_id: string;
  status: string;
  charge_reason: string | null;
  amount_cents: number;
  currency: string | null;
  stripe_livemode: boolean;
  stripe_payment_intent_id: string | null;
  stripe_charge_id: string | null;
  cancelled_at: string | null;
  refund_status: string | null;
};

async function writeSucceededOutcome(args: {
  expectedPaymentIntentId: string | null;
  attemptId: string;
  studioId: string;
  clientId: string;
  pi: Stripe.PaymentIntent;
  expectedChargeReason: string | null;
  expectedAmountCents: number | null;
  expectedCurrency: string | null;
}): Promise<SuccessPersistenceResult> {
  const admin = createAdminClient();
  const latestCharge =
    typeof args.pi.latest_charge === "string"
      ? args.pi.latest_charge
      : (args.pi.latest_charge?.id ?? null);

  const prepared = {
    amountCents: args.expectedAmountCents,
    currency: args.expectedCurrency,
  };
  const provider = { amount: args.pi.amount, currency: args.pi.currency };
  const money = compareProviderMoney(prepared, provider);
  if (!money.ok) {
    logInternal("session_payment_provider_money_mismatch", {
      attemptId: args.attemptId,
      mismatches: money.mismatches,
    });
    await recordOpsAlert({
      severity: "critical",
      event: "session_payment_provider_money_mismatch",
      message:
        "Stripe reported a succeeded PaymentIntent whose amount or currency does not equal the prepared attempt. Hone did NOT record it as succeeded; the row stays 'pending_stripe'. The charge may be real on Stripe. Manual reconciliation required.",
      studioId: args.studioId,
      clientId: args.clientId,
      stripePaymentIntentId: args.pi.id,
      route: "lib/billing/session-payment-charge:writeSucceededOutcome",
      safeDetails: {
        attempt_id: args.attemptId,
        attempted_status: "succeeded",
        ...providerMoneyMismatchDetails(prepared, provider, money.mismatches),
      },
    });
    return { persisted: false, reason: "provider_money_mismatch" };
  }

  let successQuery = admin
    .from("payment_charge_attempts")
    .update({
      status: "succeeded",
      stripe_payment_intent_id: args.pi.id,
      stripe_charge_id: latestCharge,
      stripe_status: args.pi.status,
      charged_at: new Date().toISOString(),
      failed_at: null,
      failure_code: null,
      failure_message_safe: null,
    })
    .eq("id", args.attemptId)
    .eq("studio_id", args.studioId)
    .eq("stripe_livemode", inferStripeLivemode())
    .eq("status", "pending_stripe");
  successQuery = args.expectedPaymentIntentId === null
    ? successQuery.is("stripe_payment_intent_id", null)
    : successQuery.eq("stripe_payment_intent_id", args.expectedPaymentIntentId);
  const { data: updatedRows, error } = await successQuery.select("id");
  if (error) {
    logInternal("session_payment_succeeded_write_failed", {
      code: dbErrorCode(error),
      attemptId: args.attemptId,
    });
    await recordOpsAlert({
      severity: "critical",
      event: "session_payment_succeeded_write_failed",
      message:
        "PaymentIntent succeeded but Hone could not persist the succeeded outcome on the attempt row (DB error). The charge is real on Stripe; the row stays 'pending_stripe' until reconciled (webhook backstop or manual). Manual reconciliation required.",
      studioId: args.studioId,
      clientId: args.clientId,
      stripePaymentIntentId: args.pi.id,
      route: "lib/billing/session-payment-charge:writeSucceededOutcome",
      safeDetails: {
        attempt_id: args.attemptId,
        attempted_status: "succeeded",
        db_code: error.code ?? null,
      },
    });
    return { persisted: false, reason: "db_error" };
  }
  if (!updatedRows || updatedRows.length === 0) {
    const verdict = await classifyZeroRowSuccessWrite({
      attemptId: args.attemptId,
      studioId: args.studioId,
      clientId: args.clientId,
      pi: args.pi,
      expectedChargeReason: args.expectedChargeReason,
      expectedLatestChargeId: latestCharge,
    });

    if (verdict.benign) {
      logInternal("session_payment_succeeded_write_concurrent_reconciliation", {
        attemptId: args.attemptId,
      });
      await recordOpsAlert({
        severity: "warning",
        event: "session_payment_succeeded_write_concurrent_reconciliation",
        message:
          "The succeeded-outcome update affected zero rows because another legitimate writer " +
          "(normally the payment_intent.succeeded webhook) had already persisted the IDENTICAL " +
          "charge on this attempt. Verified by authoritative re-read: same attempt, PaymentIntent, " +
          "charge lineage, studio, client, livemode, amount, currency and charge reason. " +
          "The ledger is correct and NO money reconciliation is required. " +
          "Automatic receipt dispatch is attempted by the action layer and owned by the durable " +
          "receipt_status claim; this alert asserts no receipt outcome of any kind.",
        studioId: args.studioId,
        clientId: args.clientId,
        stripePaymentIntentId: args.pi.id,
        route: "lib/billing/session-payment-charge:writeSucceededOutcome",
        safeDetails: {
          attempt_id: args.attemptId,
          attempted_status: "succeeded",
          resolution: "concurrent_writer_already_persisted",
          receipt_outcome_recorded_elsewhere: true,
        },
      });
      return { persisted: true, by: "concurrent_writer" };
    }

    logInternal("session_payment_succeeded_write_zero_rows", {
      attemptId: args.attemptId,
      recheck: verdict.why,
    });
    await recordOpsAlert({
      severity: "critical",
      event: "session_payment_succeeded_write_zero_rows",
      message:
        "PaymentIntent succeeded but the succeeded-outcome update affected zero rows (the attempt was no longer 'pending_stripe'), and an authoritative re-read could NOT prove the row records this same charge. The ledger row may be unstamped, or stamped with a different charge, while the charge is real on Stripe. Manual reconciliation required.",
      studioId: args.studioId,
      clientId: args.clientId,
      stripePaymentIntentId: args.pi.id,
      route: "lib/billing/session-payment-charge:writeSucceededOutcome",
      safeDetails: {
        attempt_id: args.attemptId,
        attempted_status: "succeeded",
        recheck_failed: verdict.why,
        observed_status: verdict.observedStatus,
      },
    });
    return { persisted: false, reason: "zero_rows" };
  }
  return { persisted: true, by: "this_invocation" };
}

async function writeFailedOutcome(args: {
  expectedPaymentIntentId: string | null;
  concurrentFailureFacts?: {
    stripeAccountId: string; stripeCustomerId: string | null;
    amountCents: number | null; currency: string | null; chargeReason: string | null;
  };
  attemptId: string;
  studioId: string;
  clientId: string;
  paymentIntentId: string | null;
  stripeStatus: string | null;
  failureCode: string | null | undefined;
  failureMessage: string | null | undefined;
}): Promise<boolean> {
  const admin = createAdminClient();
  let failureQuery = admin
    .from("payment_charge_attempts")
    .update({
      status: "failed",
      stripe_payment_intent_id: args.paymentIntentId,
      stripe_status: args.stripeStatus,
      failed_at: new Date().toISOString(),
      failure_code: sanitizeFailureCode(args.failureCode),
      failure_message_safe: sanitizeFailureMessage(args.failureMessage),
    })
    .eq("id", args.attemptId)
    .eq("studio_id", args.studioId)
    .eq("stripe_livemode", inferStripeLivemode())
    .eq("status", "pending_stripe");
  failureQuery = args.expectedPaymentIntentId === null
    ? failureQuery.is("stripe_payment_intent_id", null)
    : failureQuery.eq("stripe_payment_intent_id", args.expectedPaymentIntentId);
  const { data: updatedRows, error } = await failureQuery.select("id");
  if (error) {
    logInternal("session_payment_failed_write_failed", {
      code: dbErrorCode(error),
      attemptId: args.attemptId,
    });
    await recordOpsAlert({
      severity: "critical",
      event: "session_payment_failed_write_failed",
      message:
        "Stripe reported the payment as failed/non-success, but Hone could not persist the failed outcome on the attempt row (DB error). No charge was captured; the row may stay 'pending_stripe' until reconciled (webhook backstop or manual). Manual review required.",
      studioId: args.studioId,
      clientId: args.clientId,
      stripePaymentIntentId: args.paymentIntentId,
      route: "lib/billing/session-payment-charge:writeFailedOutcome",
      safeDetails: {
        attempt_id: args.attemptId,
        attempted_status: "failed",
        stripe_status: args.stripeStatus ?? null,
        db_code: error.code ?? null,
      },
    });
    return false;
  }
  if (!updatedRows || updatedRows.length === 0) {
    const facts = args.concurrentFailureFacts;
    if (facts && args.paymentIntentId && args.expectedPaymentIntentId === args.paymentIntentId
        && args.stripeStatus === "canceled" && facts.stripeCustomerId) {
      const { data: row, error: readError } = await admin
        .from("payment_charge_attempts")
        .select("id,studio_id,client_id,stripe_livemode,stripe_account_id,stripe_customer_id,stripe_payment_intent_id,status,stripe_status,failure_code,failed_at,amount_cents,currency,charge_reason,cancelled_at,charged_at,stripe_charge_id,refund_status")
        .eq("id", args.attemptId).maybeSingle();
      if (!readError && row
          && row.id === args.attemptId && row.studio_id === args.studioId
          && row.client_id === args.clientId && row.stripe_livemode === inferStripeLivemode()
          && row.stripe_account_id === facts.stripeAccountId
          && row.stripe_customer_id === facts.stripeCustomerId
          && row.stripe_payment_intent_id === args.paymentIntentId
          && row.status === "failed" && row.stripe_status === "canceled"
          && row.failure_code === sanitizeFailureCode(args.failureCode)
          && typeof row.failed_at === "string" && Number.isFinite(Date.parse(row.failed_at))
          && row.amount_cents === facts.amountCents && row.currency === facts.currency
          && row.charge_reason === facts.chargeReason && row.cancelled_at === null
          && row.charged_at === null && row.stripe_charge_id === null && row.refund_status === null) {
        return true;
      }
    }
    logInternal("session_payment_failed_write_zero_rows", {
      attemptId: args.attemptId,
    });
    await recordOpsAlert({
      severity: "critical",
      event: "session_payment_failed_write_zero_rows",
      message:
        "A failed-outcome update affected zero rows (the attempt was no longer 'pending_stripe'). The attempt row may not reflect the reported failure. Manual review required.",
      studioId: args.studioId,
      clientId: args.clientId,
      stripePaymentIntentId: args.paymentIntentId,
      route: "lib/billing/session-payment-charge:writeFailedOutcome",
      safeDetails: {
        attempt_id: args.attemptId,
        attempted_status: "failed",
        stripe_status: args.stripeStatus ?? null,
      },
    });
    return false;
  }
  return true;
}

async function retainNonterminalPaymentIntent(args: {
  attemptId: string; studioId: string; clientId: string;
  pi: Stripe.PaymentIntent; expectedPaymentIntentId: string | null;
}): Promise<boolean> {
  if (!args.pi.id || (args.expectedPaymentIntentId !== null && args.expectedPaymentIntentId !== args.pi.id)) {
    await recordOpsAlert({ severity: "critical", event: "session_payment_nonterminal_write_refused",
      message: "The retrieved provider intent does not match the pending attempt identity. No cancellation or terminal write was permitted.",
      studioId: args.studioId, clientId: args.clientId, route: "lib/billing/session-payment-charge",
      safeDetails: { attempt_id: args.attemptId, reason: "intent_identity_mismatch" } });
    return false;
  }
  const admin = createAdminClient();
  let query = admin.from("payment_charge_attempts")
    .update({
      stripe_payment_intent_id: args.pi.id,
      ...(typeof args.pi.status === "string" && args.pi.status.length > 0 ? { stripe_status: args.pi.status } : {}),
    })
    .eq("id", args.attemptId).eq("studio_id", args.studioId)
    .eq("stripe_livemode", inferStripeLivemode()).eq("status", "pending_stripe");
  query = args.expectedPaymentIntentId === null
    ? query.is("stripe_payment_intent_id", null)
    : query.eq("stripe_payment_intent_id", args.expectedPaymentIntentId);
  const { data, error } = await query.select("id");
  if (!error && data?.length) return true;
  await recordOpsAlert({ severity: "critical", event: "session_payment_nonterminal_write_refused",
    message: "The nonterminal provider intent could not be retained on its pending claim. No terminal outcome was recorded.",
    studioId: args.studioId, clientId: args.clientId,
    route: "lib/billing/session-payment-charge",
    safeDetails: { attempt_id: args.attemptId, stripe_payment_intent_id: args.pi.id } });
  return false;
}

export async function cancelPaymentIntentConfirmed(
  stripe: Stripe,
  pi: { id: string; amount: number; currency: string },
  stripeAccountId: string,
): Promise<Stripe.PaymentIntent> {
  const canceled = await stripe.paymentIntents.cancel(pi.id, undefined, { stripeAccount: stripeAccountId });
  if (canceled.status !== "canceled" || canceled.id !== pi.id
      || canceled.amount !== pi.amount || canceled.currency !== pi.currency) {
    throw new Error("payment_intent_cancel_not_confirmed");
  }
  return canceled;
}

async function finalizeRequiresActionPaymentIntent(args: {
  stripe: Stripe;
  expectedPaymentIntentId: string | null;
  pi: Stripe.PaymentIntent;
  stripeAccountId: string;
  attemptId: string;
  studioId: string;
  clientId: string;
  sessionId: string | null;
  appointmentId: string | null;
  route: string;
}): Promise<SessionPaymentChargeResult> {
  if (!(await retainNonterminalPaymentIntent(args))) {
    return { ok: false, outcome: "needs_manual_review", message: NEEDS_MANUAL_REVIEW_MESSAGE,
      stripePaymentIntentId: args.pi.id, attemptId: args.attemptId };
  }
  try {
    const canceled = await cancelPaymentIntentConfirmed(args.stripe, args.pi, args.stripeAccountId);
    const failedPersisted = await writeFailedOutcome({
      attemptId: args.attemptId,
      studioId: args.studioId,
      clientId: args.clientId,
      paymentIntentId: args.pi.id,
      stripeStatus: canceled.status,
      failureCode: "requires_action_canceled",
      failureMessage: AUTHENTICATION_REQUIRED_MESSAGE,
      expectedPaymentIntentId: args.pi.id,
    });
    if (!failedPersisted) return { ok: false, outcome: "needs_manual_review", message: NEEDS_MANUAL_REVIEW_MESSAGE };
    await recordOpsAlert({
      severity: "warning",
      event: "session_payment_requires_action_canceled",
      message:
        "Off-session PaymentIntent required authentication; canceled to keep Hone and Stripe consistent (terminal failed).",
      studioId: args.studioId,
      clientId: args.clientId,
      route: args.route,
      safeDetails: {
        attempt_id: args.attemptId,
        session_id: args.sessionId,
        appointment_id: args.appointmentId,
        stripe_payment_intent_id: args.pi.id,
        canceled_status: canceled.status,
      },
    });
    return {
      ok: false,
      outcome: "failed",
      message: AUTHENTICATION_REQUIRED_MESSAGE,
      failureCode: "requires_action_canceled",
    };
  } catch (cancelErr) {
    logInternal("session_payment_requires_action_cancel_failed", {
      attemptId: args.attemptId,
      paymentIntentId: args.pi.id,
      errorClass: thrownErrorClass(cancelErr),
      ...stripeErrorFields(cancelErr),
    });
    await recordOpsAlert({
      severity: "critical",
      event: "session_payment_requires_action_cancel_failed",
      message:
        "Off-session PaymentIntent required authentication and could NOT be canceled; Stripe outcome is unresolved. Row stays pending_stripe for manual review (do not assume failed).",
      studioId: args.studioId,
      clientId: args.clientId,
      route: args.route,
      safeDetails: {
        attempt_id: args.attemptId,
        session_id: args.sessionId,
        appointment_id: args.appointmentId,
        stripe_payment_intent_id: args.pi.id,
        reason: "cancel_failed",
      },
    });
    return {
      ok: false,
      outcome: "needs_manual_review",
      message: NEEDS_MANUAL_REVIEW_MESSAGE,
      stripePaymentIntentId: args.pi.id,
      attemptId: args.attemptId,
    };
  }
}

// Constraint: recover a stale pending row by reading the PaymentIntent back, never by re-creating it.
async function refuseOnProviderMoneyMismatch(args: {
  pi: Stripe.PaymentIntent;
  expectedAmountCents: number | null;
  expectedCurrency: string | null;
  attemptId: string;
  studioId: string;
  clientId: string;
  sessionId: string;
  appointmentId: string | null;
  route: string;
}): Promise<SessionPaymentChargeResult | null> {
  const prepared = { amountCents: args.expectedAmountCents, currency: args.expectedCurrency };
  const provider = { amount: args.pi.amount, currency: args.pi.currency };
  const money = compareProviderMoney(prepared, provider);
  if (money.ok) return null;
  logInternal("session_payment_provider_money_mismatch", {
    attemptId: args.attemptId,
    stripeStatus: args.pi.status,
    mismatches: money.mismatches,
  });
  await recordOpsAlert({
    severity: "critical",
    event: "session_payment_provider_money_mismatch",
    message:
      "Stripe returned a PaymentIntent for this attempt whose amount or currency does not equal the prepared attempt. Hone wrote nothing, did NOT cancel the PaymentIntent, and left the row 'pending_stripe'. Manual reconciliation required.",
    studioId: args.studioId,
    clientId: args.clientId,
    stripePaymentIntentId: args.pi.id,
    route: args.route,
    safeDetails: {
      attempt_id: args.attemptId,
      session_id: args.sessionId,
      appointment_id: args.appointmentId,
      attempted_status: args.pi.status,
      ...providerMoneyMismatchDetails(prepared, provider, money.mismatches),
    },
  });
  return {
    ok: false,
    outcome: "needs_manual_review",
    message: NEEDS_MANUAL_REVIEW_MESSAGE,
    stripePaymentIntentId: args.pi.id,
    attemptId: args.attemptId,
  };
}

async function reconcileExistingPaymentIntent(args: {
  attemptId: string;
  studioId: string;
  clientId: string;
  sessionId: string;
  appointmentId: string | null;
  stripeAccountId: string;
  attemptLivemode: boolean;
  expectedStripeCustomerId: string | null;
  paymentIntentId: string;
  expectedChargeReason: string | null;
  expectedAmountCents: number | null;
  expectedCurrency: string | null;
}): Promise<SessionPaymentChargeResult> {
  let stripe: Stripe;
  try {
    stripe = await getSessionPaymentStripe(args.studioId, "existing_account", { accountId: args.stripeAccountId, livemode: args.attemptLivemode });
  } catch (clientErr) {
    logInternal("session_payment_reconcile_client_unavailable", { attemptId: args.attemptId, errorClass: clientErr instanceof Error ? clientErr.name : "unknown" });
    return { ok: false, outcome: "needs_manual_review", message: NEEDS_MANUAL_REVIEW_MESSAGE, stripePaymentIntentId: args.paymentIntentId, attemptId: args.attemptId };
  }
  let pi: Stripe.PaymentIntent;
  try {
    pi = await stripe.paymentIntents.retrieve(
      args.paymentIntentId,
      undefined,
      { stripeAccount: args.stripeAccountId },
    );
  } catch {
    logInternal("session_payment_reconcile_retrieve_failed", {
      attemptId: args.attemptId,
      paymentIntentId: args.paymentIntentId,
      message: "Stripe PaymentIntent retrieval failed during reconciliation.",
    });
    await recordOpsAlert({
      severity: "critical",
      event: "session_payment_needs_manual_review",
      message:
        "Stripe PaymentIntent retrieve failed during reconciliation; row stays pending_stripe.",
      studioId: args.studioId,
      clientId: args.clientId,
      route: "lib/billing/session-payment-charge:reconcileExistingPaymentIntent",
      safeDetails: {
        attempt_id: args.attemptId,
        session_id: args.sessionId,
        appointment_id: args.appointmentId,
        stripe_payment_intent_id: args.paymentIntentId,
        reason: "retrieve_failed",
      },
    });
    return {
      ok: false,
      outcome: "needs_manual_review",
      message: NEEDS_MANUAL_REVIEW_MESSAGE,
    };
  }
  if (typeof pi.id !== "string" || pi.id !== args.paymentIntentId) {
    await recordOpsAlert({ severity: "critical", event: "session_payment_provider_identity_mismatch",
      message: "Retrieved PaymentIntent does not match the pending attempt. No cancellation or outcome write was permitted.",
      studioId: args.studioId, clientId: args.clientId,
      route: "lib/billing/session-payment-charge:reconcileExistingPaymentIntent",
      safeDetails: { attempt_id: args.attemptId, expected_payment_intent_id: args.paymentIntentId,
        observed_payment_intent_id: typeof pi.id === "string" ? pi.id : null } });
    return { ok: false, outcome: "needs_manual_review", message: NEEDS_MANUAL_REVIEW_MESSAGE,
      stripePaymentIntentId: args.paymentIntentId, attemptId: args.attemptId };
  }
  const moneyRefusal = await refuseOnProviderMoneyMismatch({
    pi,
    expectedAmountCents: args.expectedAmountCents,
    expectedCurrency: args.expectedCurrency,
    attemptId: args.attemptId,
    studioId: args.studioId,
    clientId: args.clientId,
    sessionId: args.sessionId,
    appointmentId: args.appointmentId,
    route: "lib/billing/session-payment-charge:reconcileExistingPaymentIntent",
  });
  if (moneyRefusal) return moneyRefusal;
  if (pi.status === "succeeded") {
    const persistence = await writeSucceededOutcome({
      attemptId: args.attemptId,
      studioId: args.studioId,
      clientId: args.clientId,
      pi,
      expectedChargeReason: args.expectedChargeReason,
      expectedAmountCents: args.expectedAmountCents,
      expectedCurrency: args.expectedCurrency,
      expectedPaymentIntentId: args.paymentIntentId,
    });
    if (!persistence.persisted) {
      return {
        ok: false,
        outcome: "needs_manual_review",
        message: SUCCESS_NOT_PERSISTED_MESSAGE,
        stripePaymentIntentId: pi.id,
        attemptId: args.attemptId,
      };
    }
    const latestCharge =
      typeof pi.latest_charge === "string"
        ? pi.latest_charge
        : (pi.latest_charge?.id ?? null);
    return {
      ok: true,
      outcome: "succeeded",
      stripePaymentIntentId: pi.id,
      stripeChargeId: latestCharge,
      committedNow: persistence.by === "this_invocation",
      concurrentlyReconciled: persistence.by === "concurrent_writer",
    };
  }
  if (pi.status === "requires_action") {
    return finalizeRequiresActionPaymentIntent({
      stripe,
      pi,
      expectedPaymentIntentId: args.paymentIntentId,
      stripeAccountId: args.stripeAccountId,
      attemptId: args.attemptId,
      studioId: args.studioId,
      clientId: args.clientId,
      sessionId: args.sessionId,
      appointmentId: args.appointmentId,
      route: "lib/billing/session-payment-charge:reconcileExistingPaymentIntent",
    });
  }
  if (pi.status !== "canceled") {
    await retainNonterminalPaymentIntent({ ...args, pi, expectedPaymentIntentId: args.paymentIntentId });
    return { ok: false, outcome: "needs_manual_review", message: NEEDS_MANUAL_REVIEW_MESSAGE,
      stripePaymentIntentId: pi.id, attemptId: args.attemptId };
  }
  const failedPersisted = await writeFailedOutcome({
    attemptId: args.attemptId,
    studioId: args.studioId,
    clientId: args.clientId,
    paymentIntentId: pi.id,
    stripeStatus: pi.status,
    failureCode: pi.last_payment_error?.code ?? pi.status,
    failureMessage: "Stripe could not charge the saved card.",
    expectedPaymentIntentId: args.paymentIntentId,
    concurrentFailureFacts: {
      stripeAccountId: args.stripeAccountId, stripeCustomerId: args.expectedStripeCustomerId,
      amountCents: args.expectedAmountCents, currency: args.expectedCurrency,
      chargeReason: args.expectedChargeReason,
    },
  });
  if (!failedPersisted) return { ok: false, outcome: "needs_manual_review", message: NEEDS_MANUAL_REVIEW_MESSAGE };
  await recordOpsAlert({
    severity: "warning",
    event: "session_payment_charge_failed",
    message: `Reconciled PaymentIntent status: ${pi.status}`,
    studioId: args.studioId,
    clientId: args.clientId,
    route: "lib/billing/session-payment-charge:reconcileExistingPaymentIntent",
    safeDetails: {
      attempt_id: args.attemptId,
      session_id: args.sessionId,
      appointment_id: args.appointmentId,
      stripe_payment_intent_id: pi.id,
      stripe_status: pi.status,
      failure_code: pi.last_payment_error?.code ?? pi.status,
    },
  });
  return {
    ok: false,
    outcome: "failed",
    message: "Stripe could not charge the saved card.",
    failureCode: pi.last_payment_error?.code ?? pi.status,
  };
}

async function canCreateInCurrentPaymentCountry(args: {
  studioId: string; stripeAccountId: string; livemode: boolean;
}): Promise<boolean> {
  const { livemode } = args;
  const jurisdiction = await getStudioPaymentJurisdiction(args.studioId);
  if (!jurisdiction.ok) return false;
  const admin = createAdminClient();
  const { data: settings, error } = await admin
    .from("studio_payment_settings")
    .select("stripe_account_id, stripe_livemode, stripe_account_country, stripe_account_country_conflict")
    .eq("studio_id", args.studioId)
    .eq("stripe_livemode", livemode)
    .eq("stripe_account_id", args.stripeAccountId)
    .maybeSingle();
  if (error || !settings || settings.stripe_account_id !== args.stripeAccountId
      || settings.stripe_livemode !== args.livemode) return false;
  return accountCountryChargeable(accountCountryVerdict(
    jurisdiction.jurisdiction.country,
    settings.stripe_account_country,
    settings.stripe_account_country_conflict,
  ));
}

const PLATFORM_FEE_NOT_READY_MESSAGE =
  "Nothing was charged. Card payments for treatments are not open for this studio yet. The studio owner can see what is needed in Settings, Payments.";

async function refuseWithoutPlatformFee(
  attempt: { id: string; studio_id: string; client_id: string; appointment_id: string | null },
  reason: "not_enabled" | "first_request_unknown",
): Promise<SessionPaymentChargeResult> {
  await recordOpsAlert({
    severity: reason === "not_enabled" ? "warning" : "critical",
    event: "platform_fee_charge_refused",
    message: reason === "not_enabled"
      ? "A studio that must have the platform fee first tried to take a treatment payment without it. Nothing was sent to Stripe."
      : "A US treatment payment was sent earlier without a recorded platform fee. No new request was sent to Stripe.",
    studioId: attempt.studio_id,
    clientId: attempt.client_id,
    appointmentId: attempt.appointment_id,
    route: "lib/billing/session-payment-charge:runSessionPaymentCharge",
    safeDetails: { attempt_id: attempt.id, reason },
  });
  if (reason === "first_request_unknown") return { ok: false, outcome: "needs_manual_review", message: NEEDS_MANUAL_REVIEW_MESSAGE, attemptId: attempt.id };
  return { ok: false, outcome: "blocked", message: PLATFORM_FEE_NOT_READY_MESSAGE };
}

// Constraint: one command claims the payment and stores its fee, so the fee sent is always the fee stored.
async function claimWithPlatformFee(
  admin: ReturnType<typeof createAdminClient>,
  args: { p_attempt_id: string; p_practitioner_id: string; p_idempotency_key: string; p_fee_in_use: boolean },
  feeRequired: boolean,
) {
  const claimed = await admin.rpc("claim_session_payment_with_platform_fee", args);
  if (!platformFeeNotInstalled(claimed.error)) return claimed;
  return feeRequired ? { data: { result: "platform_fee_not_enabled" }, error: null } : null;
}

// Constraint: null = no fee stored, also before 0597; undefined = unknown, so nothing may be sent.
async function readStoredPlatformFee(admin: ReturnType<typeof createAdminClient>, attemptId: string, studioId: string): Promise<number | null | undefined> {
  try {
    const { data, error } = await withinPlatformFeeReadLimit(
      admin.from("payment_charge_attempts").select("platform_fee_cents").eq("id", attemptId).eq("studio_id", studioId).maybeSingle(),
    );
    if (platformFeeNotInstalled(error)) return null;
    return error || !data ? undefined : (data.platform_fee_cents ?? null);
  } catch {
    return undefined;
  }
}

export async function runSessionPaymentCharge(args: {
  attemptId: string;
  studioId: string;
  practitionerId: string;
}): Promise<SessionPaymentChargeResult> {
  const livemode = inferStripeLivemode();

  const admin = createAdminClient();

  const { data: attemptRow, error: attemptError } = await admin
    .from("payment_charge_attempts")
    // Constraint: every column, so a stored platform fee arrives in this one read, before and after 0597.
    .select("*")
    .eq("id", args.attemptId)
    .eq("studio_id", args.studioId)
    .maybeSingle();
  if (attemptError) logInternal("session_payment_attempt_load_failed", { attemptId: args.attemptId, dbErrorCode: dbErrorCode(attemptError) });
  if (!attemptRow) {
    return {
      ok: false,
      outcome: "not_found",
      message: "Session payment attempt not found.",
    };
  }
  if (
    attemptRow.charge_reason !== "session_payment" &&
    attemptRow.charge_reason !== "no_show_fee" &&
    attemptRow.charge_reason !== "late_cancellation_fee"
  ) {
    return {
      ok: false,
      outcome: "blocked",
      message: "This attempt has an unsupported charge reason.",
    };
  }
  const liveHold = liveChargeReasonBlockMessage(attemptRow.charge_reason, livemode, args.studioId);
  if (liveHold) {
    return { ok: false, outcome: "live_mode_blocked", message: liveHold };
  }
  if (isPreparedChargeExpired(attemptRow)) {
    await expireStalePreparedCharges(admin, { studioId: attemptRow.studio_id, attemptId: attemptRow.id });
    return { ok: false, outcome: "blocked", message: PREPARED_CHARGE_EXPIRED_MESSAGE };
  }
  const isNewManualFee = attemptRow.status === "ready";
  if (isNewManualFee) {
    const settingHold = await loadManualFeeExecuteHold(admin, attemptRow);
    if (settingHold) {
      return { ok: false, outcome: "blocked", message: settingHold };
    }
  }
  if (parsePaymentCurrency(attemptRow.currency) === null) {
    return {
      ok: false,
      outcome: "blocked",
      message: "The currency of this charge could not be verified, so it was not run.",
    };
  }
  if (attemptRow.stripe_livemode !== livemode) {
    return {
      ok: false,
      outcome: "live_mode_blocked",
      message: LIVE_MODE_BLOCKED_MESSAGE,
    };
  }

  if (attemptRow.status === "succeeded") {
    return {
      ok: true,
      outcome: "succeeded",
      stripePaymentIntentId: attemptRow.stripe_payment_intent_id ?? "",
      stripeChargeId: null,
      committedNow: false,
    };
  }
  if (
    attemptRow.status === "failed" ||
    attemptRow.status === "cancelled" ||
    attemptRow.status === "blocked"
  ) {
    return {
      ok: false,
      outcome: "blocked",
      message: "This session payment cannot be retried.",
    };
  }

  const cardAuth = await getChargeReadyCardAuthorizationStatus({
    studioId: attemptRow.studio_id,
    clientId: attemptRow.client_id,
  });
  if (cardAuth.kind === "authorization_unverified") {
    return {
      ok: false,
      outcome: "authorization_not_current",
      message:
        "Card authorization could not be verified. Refresh and try again.",
    };
  }
  if (cardAuth.kind === "signed_current_but_card_pointer_stale") {
    return {
      ok: false,
      outcome: "authorization_not_current",
      message:
        "Client must re-sign the current card authorization for the card on file.",
    };
  }
  if (cardAuth.kind !== "signed_current") {
    return {
      ok: false,
      outcome: "authorization_not_current",
      message:
        "Card authorization is no longer current. Ask the client to re-sign the updated card authorization before charging this session.",
    };
  }
  if (cardAuth.signatureId !== attemptRow.card_authorization_signature_id) {
    return {
      ok: false,
      outcome: "authorization_not_current",
      message:
        "Card authorization signature has changed since the session payment was prepared. Prepare a new attempt against the current signature.",
    };
  }

  if (
    !attemptRow.client_payment_method_id ||
    !attemptRow.card_authorization_signature_id ||
    !attemptRow.stripe_account_id ||
    !attemptRow.stripe_customer_id ||
    !attemptRow.stripe_payment_method_id
  ) {
    return {
      ok: false,
      outcome: "blocked",
      message: "Session payment attempt is missing required card lineage.",
    };
  }
  const lineage = await loadCardAndVerifyLineage({
    studioId: attemptRow.studio_id,
    clientId: attemptRow.client_id,
    clientPaymentMethodId: attemptRow.client_payment_method_id,
    expectedSignatureId: attemptRow.card_authorization_signature_id,
    expectedStripeAccountId: attemptRow.stripe_account_id,
    expectedStripeCustomerId: attemptRow.stripe_customer_id,
    expectedStripePaymentMethodId: attemptRow.stripe_payment_method_id,
    attemptCreatedAt: attemptRow.created_at ?? null,
    requireAccountReady: attemptRow.status === "ready",
  });
  if (!lineage.ok) {
    return {
      ok: false,
      outcome: "lineage_mismatch",
      message: GENERIC_LINEAGE_MISMATCH_MESSAGE,
      blockingReasons: lineage.reasons,
    };
  }
  const card = lineage.card;

  let stripe: Stripe | undefined;
  if (attemptRow.status === "ready") {
    try {
      stripe = await getSessionPaymentStripe(attemptRow.studio_id, "new_money", { accountId: card.stripe_account_id, livemode });
    } catch (clientErr) {
      logInternal("session_payment_stripe_client_unavailable", {
        attemptId: attemptRow.id,
        errorClass: thrownErrorClass(clientErr),
      });
      return {
        ok: false,
        outcome: "blocked",
        message: STRIPE_UNAVAILABLE_MESSAGE,
      };
    }
  }

  if (card.status !== "active" && attemptRow.status === "ready") {
    let checker: Stripe;
    try {
      checker = stripe ?? (await getSessionPaymentStripe(attemptRow.studio_id, "new_money", { accountId: card.stripe_account_id, livemode }));
    } catch {
      return { ok: false, outcome: "blocked", message: STRIPE_UNAVAILABLE_MESSAGE };
    }
    if (!(await replacedCardStillAttached(checker, card))) {
      return {
        ok: false,
        outcome: "lineage_mismatch",
        message: GENERIC_LINEAGE_MISMATCH_MESSAGE,
        blockingReasons: ["The replaced card's Stripe payment method is no longer attached."],
      };
    }
  }

  const currentCountryArgs = {
    studioId: attemptRow.studio_id, stripeAccountId: card.stripe_account_id, livemode,
  };
  const countryCheckedBeforeClaim = attemptRow.status !== "pending_stripe"
    && !attemptRow.stripe_payment_intent_id;
  if (countryCheckedBeforeClaim && !(await canCreateInCurrentPaymentCountry(currentCountryArgs))) {
    return { ok: false, outcome: "blocked",
      message: "The studio's payment country or Stripe account country could not be verified. Refresh the payment settings or contact Hone support before charging." };
  }

  if (
    countryCheckedBeforeClaim &&
    (attemptRow.charge_reason === "no_show_fee" || attemptRow.charge_reason === "late_cancellation_fee")
  ) {
    const oneFeeRefusal = await oneFeeExecuteVerdict(admin, attemptRow, livemode, new Date());
    if (oneFeeRefusal) {
      return { ok: false, outcome: "blocked", message: oneFeeRefusal };
    }
  }

  if (isNewManualFee) {
    const preClaimHold = await loadManualFeeExecuteHold(admin, attemptRow);
    if (preClaimHold) {
      return { ok: false, outcome: "blocked", message: preClaimHold };
    }
  }

  if (countryCheckedBeforeClaim && attemptRow.charge_reason === "session_payment" && attemptRow.appointment_id && attemptRow.session_id) {
    const cardGuard = await checkAppointmentCardMoney({
      studioId: attemptRow.studio_id, appointmentId: attemptRow.appointment_id, sessionId: attemptRow.session_id,
      livemode, countPrepared: false, excludeAttemptId: attemptRow.id,
    });
    if (cardGuard !== "clear") {
      return { ok: false, outcome: "blocked", message: cardGuard === "unavailable" ? CARD_GUARD_UNAVAILABLE_ERROR : CARD_MONEY_ELSEWHERE_ERROR };
    }
  }

  const feeInUse = platformFeeOn() && canCarryPlatformFee(attemptRow);
  const feeRequired = needsPlatformFee(attemptRow, livemode);
  // Constraint: with the switch off the claim itself still decides a live US payment: only an exempt studio passes.
  const claimsWithFee = feeInUse || (feeRequired && attemptRow.status === "ready");

  // Constraint: the idempotency key is deterministic so a retry reuses it.
  const idempotencyKey = buildIdempotencyKey(attemptRow.id, attemptRow.charge_reason ?? "session_payment");
  const claimArgs = {
    p_attempt_id: attemptRow.id,
    p_practitioner_id: args.practitionerId,
    p_idempotency_key: idempotencyKey,
  };
  const claimedWithFee = claimsWithFee ? await claimWithPlatformFee(admin, { ...claimArgs, p_fee_in_use: feeInUse }, feeRequired) : null;
  const { data: claimRows, error: claimErr } = claimedWithFee ?? (await admin.rpc("claim_session_payment_charge_attempt", claimArgs));
  if (claimErr) {
    logInternal("session_payment_claim_rpc_failed", {
      code: dbErrorCode(claimErr),
      attemptId: attemptRow.id,
    });
    if (claimsWithFee && attemptRow.status === "ready") {
      return { ok: false, outcome: "failed", message: "Nothing was charged. We could not start the payment. Please try again." };
    }
    return {
      ok: false,
      outcome: "failed",
      message: livemode
        ? "We could not start the charge. Please try again."
        : "We could not start the test charge. Please try again.",
    };
  }
  const claim = (Array.isArray(claimRows) ? claimRows[0] : claimRows) as
    | ClaimRow
    | null;
  if (!claim) {
    return {
      ok: false,
      outcome: "failed",
      message: livemode
        ? "We could not start the charge. Please try again."
        : "We could not start the test charge. Please try again.",
    };
  }

  if (claim.result === "platform_fee_not_enabled") return refuseWithoutPlatformFee(attemptRow, "not_enabled");
  if (claim.result === "already_succeeded") {
    return {
      ok: true,
      outcome: "succeeded",
      stripePaymentIntentId: claim.stripe_payment_intent_id ?? "",
      stripeChargeId: null,
      committedNow: false,
    };
  }
  if (claim.result === "settled_externally") {
    return {
      ok: false,
      outcome: "blocked",
      message: SETTLED_EXTERNALLY_MESSAGE,
    };
  }

  // Constraint: 0477 refuses as not_ready when another chart of the visit holds card money.
  if (claim.result === "not_ready" && attemptRow.charge_reason === "session_payment" && attemptRow.appointment_id && attemptRow.session_id) {
    const elsewhere = await checkAppointmentCardMoney({
      studioId: attemptRow.studio_id, appointmentId: attemptRow.appointment_id, sessionId: attemptRow.session_id,
      livemode, countPrepared: false, excludeAttemptId: attemptRow.id,
    });
    if (elsewhere === "card_money_elsewhere") {
      return { ok: false, outcome: "blocked", message: CARD_MONEY_ELSEWHERE_ERROR };
    }
  }

  if (
    claim.result === "not_found" ||
    claim.result === "not_authorized" ||
    claim.result === "not_ready"
  ) {
    return {
      ok: false,
      outcome:
        claim.result === "not_authorized" ? "not_authorized" : "blocked",
      message:
        claim.result === "not_authorized"
          ? "You don't have permission to charge this session payment."
          : "This session payment is not in a chargeable state.",
    };
  }

  // Security: only a won claim, or a pending one being reconciled, may reach Stripe.
  if (claim.result !== "claimed" && claim.result !== "already_pending") {
    logInternal("session_payment_claim_result_unknown", { attemptId: attemptRow.id });
    return { ok: false, outcome: "blocked", message: "This session payment is not in a chargeable state." };
  }

  if (claim.result === "already_pending") {
    if (claim.stripe_payment_intent_id) {
      return reconcileExistingPaymentIntent({
        attemptId: attemptRow.id,
        studioId: attemptRow.studio_id,
        clientId: attemptRow.client_id,
        sessionId: attemptRow.session_id,
        appointmentId: attemptRow.appointment_id,
        stripeAccountId: card.stripe_account_id,
        attemptLivemode: attemptRow.stripe_livemode,
        paymentIntentId: claim.stripe_payment_intent_id,
        expectedStripeCustomerId: attemptRow.stripe_customer_id,
        expectedChargeReason: attemptRow.charge_reason ?? null,
        expectedAmountCents: attemptRow.amount_cents,
        expectedCurrency: attemptRow.currency,
      });
    }
    if (
      attemptRow.charge_reason === "late_cancellation_fee" ||
      attemptRow.charge_reason === "no_show_fee"
    ) {
      await recordOpsAlert({
        severity: "critical",
        event: "session_payment_needs_manual_review",
        message: "A manual fee is pending with no PaymentIntent id. Only the first sender may call Stripe, so this was not retried.",
        studioId: attemptRow.studio_id,
        clientId: attemptRow.client_id,
        route: "lib/billing/session-payment-charge:runSessionPaymentCharge",
        safeDetails: {
          attempt_id: attemptRow.id,
          session_id: attemptRow.session_id,
          appointment_id: attemptRow.appointment_id,
          reason: "fee_pending_no_pi_single_sender",
        },
      });
      return {
        ok: false,
        outcome: "needs_manual_review",
        message: NEEDS_MANUAL_REVIEW_MESSAGE,
        attemptId: attemptRow.id,
      };
    }
    const claimedAt = claim.updated_at
      ? new Date(claim.updated_at).getTime()
      : 0;
    const ageMin = (Date.now() - claimedAt) / 60000;
    if (
      claimedAt > 0 &&
      Number.isFinite(ageMin) &&
      ageMin <= RECONCILIATION_WINDOW_MINUTES
    ) {
    } else {
      await recordOpsAlert({
        severity: "critical",
        event: "session_payment_needs_manual_review",
        message:
          "Pending claim is older than the reconciliation window and has no PaymentIntent id.",
        studioId: attemptRow.studio_id,
        clientId: attemptRow.client_id,
        route: "lib/billing/session-payment-charge:runSessionPaymentCharge",
        safeDetails: {
          attempt_id: attemptRow.id,
          session_id: attemptRow.session_id,
          appointment_id: attemptRow.appointment_id,
          reason: "stale_pending_no_pi",
          age_minutes_floor: Math.floor(ageMin),
        },
      });
      return {
        ok: false,
        outcome: "needs_manual_review",
        message: NEEDS_MANUAL_REVIEW_MESSAGE,
      };
    }
  }

  if (!(await canCreateInCurrentPaymentCountry(currentCountryArgs))) {
    return { ok: false, outcome: "needs_manual_review", message: NEEDS_MANUAL_REVIEW_MESSAGE,
      attemptId: attemptRow.id };
  }

  if (isNewManualFee) {
    const postClaimHold = await loadManualFeeExecuteHold(admin, attemptRow);
    if (postClaimHold) {
      return { ok: false, outcome: "needs_manual_review", message: NEEDS_MANUAL_REVIEW_MESSAGE, attemptId: attemptRow.id };
    }
  }

  // Constraint: another press won the claim after this one read the row as ready, so its fee is read again.
  const claimedMeanwhile = claim.platform_fee_cents === undefined && claim.result === "already_pending" && attemptRow.status === "ready";
  const storedFeeCents = claimedMeanwhile ? await readStoredPlatformFee(admin, attemptRow.id, attemptRow.studio_id) : ((claim.platform_fee_cents === undefined ? attemptRow.platform_fee_cents : claim.platform_fee_cents) ?? null);
  if (storedFeeCents === undefined) return { ok: false, outcome: "blocked", message: STRIPE_UNAVAILABLE_MESSAGE };
  const platformFeeCents: number | null = storedFeeCents;
  const exempt = Boolean(claim.platform_fee_exemption_id ?? attemptRow.platform_fee_exemption_id);
  if (feeRequired && !exempt && platformFeeCents === null && computePlatformFeeCents(attemptRow.amount_cents, PLATFORM_FEE_BPS) > 0) {
    return refuseWithoutPlatformFee(attemptRow, "first_request_unknown");
  }

  const sender = stripe ?? (await getSessionPaymentStripe(attemptRow.studio_id, "new_money", { accountId: card.stripe_account_id, livemode }));
  // Constraint: the SDK may send this create again under the same key; count every send.
  let sends = 0;
  const countSend = (event: Stripe.RequestEvent) => {
    if (event.idempotency_key === idempotencyKey) sends += 1;
  };
  if (typeof sender.on === "function") sender.on("request", countSend);
  let pi: Stripe.PaymentIntent;
  try {
    pi = await sender.paymentIntents.create(
      {
        amount: attemptRow.amount_cents,
        currency: attemptRow.currency,
        customer: card.stripe_customer_id,
        payment_method: card.stripe_payment_method_id,
        confirm: true,
        off_session: true,
        // Constraint: the only application fee. It comes out of the studio's money, not the client's price.
        ...(platformFeeCents !== null ? { application_fee_amount: platformFeeCents } : {}),
        description: buildChargeDescription(attemptRow),
        metadata: {
          hone_studio_id: attemptRow.studio_id,
          hone_client_id: attemptRow.client_id,
          hone_session_id: attemptRow.session_id,
          hone_appointment_id: attemptRow.appointment_id ?? "",
          hone_session_payment_charge_attempt_id: attemptRow.id,
          hone_charge_reason: attemptRow.charge_reason,
          hone_card_authorization_signature_id:
            attemptRow.card_authorization_signature_id,
          hone_environment: livemode ? "live" : "test",
        },
      },
      {
        stripeAccount: card.stripe_account_id,
        idempotencyKey,
        ...(attemptRow.charge_reason === "late_cancellation_fee" || attemptRow.charge_reason === "no_show_fee"
          ? { maxNetworkRetries: 0 }
          : {}),
      },
    );
  } catch (err) {
    // Constraint: a refusal after any earlier send of this key says nothing about that send, so it is never terminal.
    const refusedRetry = (sends > 1 || claim.result !== "claimed") && !(err instanceof Stripe.errors.StripeCardError)
      && !(err as { payment_intent?: unknown }).payment_intent;
    if (
      err instanceof Stripe.errors.StripeError &&
      isDefinitiveChargeRefusal(err) &&
      !refusedRetry
    ) {
      const decline = err as unknown as {
        code?: string;
        type?: string;
        message?: string;
        payment_intent?: { id?: string; status?: string };
      };
      const paymentIntent = decline.payment_intent;
      const piId = paymentIntent?.id ?? null;
      const piStatus = paymentIntent?.status ?? null;
      if ((piId || piStatus) && piStatus !== "canceled") {
        if (piId) {
          await retainNonterminalPaymentIntent({
            attemptId: attemptRow.id,
            studioId: attemptRow.studio_id,
            clientId: attemptRow.client_id,
            pi: { id: piId, status: piStatus } as unknown as Stripe.PaymentIntent,
            expectedPaymentIntentId: attemptRow.stripe_payment_intent_id,
          });
        }
        await recordOpsAlert({ severity: "critical", event: "session_payment_needs_manual_review",
          message: "Stripe returned an error with an intent that is not confirmed canceled. No terminal failure was recorded.",
          studioId: attemptRow.studio_id, clientId: attemptRow.client_id,
          route: "lib/billing/session-payment-charge:runSessionPaymentCharge",
          safeDetails: { attempt_id: attemptRow.id, stripe_payment_intent_id: piId, stripe_status: piStatus } });
        return { ok: false, outcome: "needs_manual_review", message: NEEDS_MANUAL_REVIEW_MESSAGE,
          attemptId: attemptRow.id, ...(piId ? { stripePaymentIntentId: piId } : {}) };
      }
      // Constraint: a refused replay proves nothing about the first send, so the attempt keeps its slot.
      if (claim.result !== "claimed" && !piId && !piStatus && !(err instanceof Stripe.errors.StripeCardError)) {
        logInternal("session_payment_stripe_error", { attemptId: attemptRow.id, ...stripeErrorFields(err) });
        await recordOpsAlert({ severity: "critical", event: "session_payment_needs_manual_review",
          message: "Stripe refused a replayed charge before it could return the first attempt's result. The attempt stays pending.",
          studioId: attemptRow.studio_id, clientId: attemptRow.client_id,
          route: "lib/billing/session-payment-charge:runSessionPaymentCharge",
          safeDetails: { attempt_id: attemptRow.id, stripe_error_type: err.type, stripe_error_code: err.code ?? null } });
        return { ok: false, outcome: "needs_manual_review", message: NEEDS_MANUAL_REVIEW_MESSAGE, attemptId: attemptRow.id };
      }
      // Constraint: record "no PaymentIntent created" only on a definitive non-card refusal that carries no intent.
      const noIntentProven =
        claim.result === "claimed" && !piId && !piStatus && !(err instanceof Stripe.errors.StripeCardError);
      const failedPersisted = await writeFailedOutcome({
        attemptId: attemptRow.id,
        studioId: attemptRow.studio_id,
        clientId: attemptRow.client_id,
        paymentIntentId: piId,
        stripeStatus: piStatus ?? (noIntentProven ? STRIPE_NO_INTENT_CREATED : null),
        failureCode: err.code ?? piStatus,
        failureMessage: "Stripe could not charge the saved card.",
        expectedPaymentIntentId: attemptRow.stripe_payment_intent_id,
      });
      if (!failedPersisted) return { ok: false, outcome: "needs_manual_review", message: NEEDS_MANUAL_REVIEW_MESSAGE };
      logInternal("session_payment_stripe_error", {
        attemptId: attemptRow.id,
        ...stripeErrorFields(err),
      });
      await recordOpsAlert({
        severity:
          err.code === "authentication_required" ? "critical" : "warning",
        event: "session_payment_charge_failed",
        message: "Stripe refused the saved-card charge.",
        studioId: attemptRow.studio_id,
        clientId: attemptRow.client_id,
        route: "lib/billing/session-payment-charge:runSessionPaymentCharge",
        safeDetails: {
          attempt_id: attemptRow.id,
          session_id: attemptRow.session_id,
          appointment_id: attemptRow.appointment_id,
          stripe_payment_intent_id: piId,
          failure_code: err.code ?? null,
          stripe_status: piStatus,
          stripe_error_type: err.type,
        },
      });
      return {
        ok: false,
        outcome: "failed",
        message:
          err.code === "authentication_required"
            ? AUTHENTICATION_REQUIRED_MESSAGE
            : "Stripe could not charge the saved card.",
        failureCode: err.code ?? null,
      };
    }
    logInternal("session_payment_stripe_unknown_error", {
      attemptId: attemptRow.id,
      message: "Stripe charge call did not return a clear outcome.",
    });
    await recordOpsAlert({
      severity: "critical",
      event: "session_payment_needs_manual_review",
      message:
        "Unknown error after claim; row stays pending_stripe. Reconcile via Stripe dashboard.",
      studioId: attemptRow.studio_id,
      clientId: attemptRow.client_id,
      route: "lib/billing/session-payment-charge:runSessionPaymentCharge",
      safeDetails: {
        attempt_id: attemptRow.id,
        session_id: attemptRow.session_id,
        appointment_id: attemptRow.appointment_id,
        reason: "unknown_error_after_claim",
      },
    });
    return {
      ok: false,
      outcome: "needs_manual_review",
      message: NEEDS_MANUAL_REVIEW_MESSAGE,
    };
  } finally {
    if (typeof sender.off === "function") sender.off("request", countSend);
  }

  // Constraint: check the money before any status branch.
  const moneyRefusal = await refuseOnProviderMoneyMismatch({
    pi,
    expectedAmountCents: attemptRow.amount_cents,
    expectedCurrency: attemptRow.currency,
    attemptId: attemptRow.id,
    studioId: attemptRow.studio_id,
    clientId: attemptRow.client_id,
    sessionId: attemptRow.session_id,
    appointmentId: attemptRow.appointment_id,
    route: "lib/billing/session-payment-charge:runSessionPaymentCharge",
  });
  if (moneyRefusal) return moneyRefusal;
  if (pi.status === "succeeded") {
    const persistence = await writeSucceededOutcome({
      attemptId: attemptRow.id,
      studioId: attemptRow.studio_id,
      clientId: attemptRow.client_id,
      pi,
      expectedChargeReason: attemptRow.charge_reason ?? null,
      expectedAmountCents: attemptRow.amount_cents,
      expectedCurrency: attemptRow.currency,
      expectedPaymentIntentId: attemptRow.stripe_payment_intent_id,
    });
    if (!persistence.persisted) {
      return {
        ok: false,
        outcome: "needs_manual_review",
        message: SUCCESS_NOT_PERSISTED_MESSAGE,
        stripePaymentIntentId: pi.id,
        attemptId: attemptRow.id,
      };
    }
    const latestCharge =
      typeof pi.latest_charge === "string"
        ? pi.latest_charge
        : (pi.latest_charge?.id ?? null);
    return {
      ok: true,
      outcome: "succeeded",
      stripePaymentIntentId: pi.id,
      stripeChargeId: latestCharge,
      committedNow: persistence.by === "this_invocation",
      concurrentlyReconciled: persistence.by === "concurrent_writer",
    };
  }

  if (pi.status === "requires_action") {
    return finalizeRequiresActionPaymentIntent({
      stripe: sender,
      pi,
      expectedPaymentIntentId: attemptRow.stripe_payment_intent_id,
      stripeAccountId: card.stripe_account_id,
      attemptId: attemptRow.id,
      studioId: attemptRow.studio_id,
      clientId: attemptRow.client_id,
      sessionId: attemptRow.session_id,
      appointmentId: attemptRow.appointment_id,
      route: "lib/billing/session-payment-charge:runSessionPaymentCharge",
    });
  }

  if (pi.status !== "canceled") {
    await retainNonterminalPaymentIntent({ attemptId: attemptRow.id, studioId: attemptRow.studio_id,
      clientId: attemptRow.client_id, pi, expectedPaymentIntentId: attemptRow.stripe_payment_intent_id });
    return { ok: false, outcome: "needs_manual_review", message: NEEDS_MANUAL_REVIEW_MESSAGE,
      stripePaymentIntentId: pi.id, attemptId: attemptRow.id };
  }
  const failedPersisted = await writeFailedOutcome({
    attemptId: attemptRow.id,
    studioId: attemptRow.studio_id,
    clientId: attemptRow.client_id,
    paymentIntentId: pi.id,
    stripeStatus: pi.status,
    failureCode: pi.last_payment_error?.code ?? pi.status,
    failureMessage: "Stripe could not charge the saved card.",
    expectedPaymentIntentId: attemptRow.stripe_payment_intent_id,
  });
  if (!failedPersisted) return { ok: false, outcome: "needs_manual_review", message: NEEDS_MANUAL_REVIEW_MESSAGE };
  await recordOpsAlert({
    severity: "warning",
    event: "session_payment_charge_failed",
    message: `PaymentIntent status post-create: ${pi.status}`,
    studioId: attemptRow.studio_id,
    clientId: attemptRow.client_id,
    route: "lib/billing/session-payment-charge:runSessionPaymentCharge",
    safeDetails: {
      attempt_id: attemptRow.id,
      session_id: attemptRow.session_id,
      appointment_id: attemptRow.appointment_id,
      stripe_payment_intent_id: pi.id,
      stripe_status: pi.status,
      failure_code: pi.last_payment_error?.code ?? pi.status,
    },
  });
  return {
    ok: false,
    outcome: "failed",
    message: "Stripe could not charge the saved card.",
    failureCode: pi.last_payment_error?.code ?? pi.status,
  };
}
