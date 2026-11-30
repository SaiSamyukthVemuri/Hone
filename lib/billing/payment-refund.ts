import "server-only";
import Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { getSessionPaymentStripe } from "@/lib/stripe/session-payment-stripe";
import { ACCOUNT_MISMATCH_MESSAGE, StripePlatformUnavailableError } from "@/lib/stripe/studio-platform";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { isDefinitiveStripeRefusal } from "@/lib/billing/stripe-error-outcome";
import {
  compareProviderMoney,
  providerMoneyMismatchDetails,
} from "@/lib/billing/provider-money-facts";
import { dbErrorCode } from "@/lib/logging/error-class";

// ---------------------------------------------------------------------------
// PR #178. refundPaymentChargeAttempt.
// ---------------------------------------------------------------------------
//
// Manual refund helper for a succeeded payment_charge_attempts row.
// Mode-aware: runs in the deployment's Stripe mode (test or live) and
// refuses rows whose stripe_livemode does not match it.
// Reason-agnostic by construction:
// today only `session_payment` rows reach status='succeeded' in
// production, but the same helper will refund a future
// `late_cancellation_fee` or `no_show_fee` row without code
// change. The discriminator the helper reads is the row's
// charge_reason (recorded as metadata on the Stripe refund).
//
// What this helper DOES
// ---------------------
//   1. Refuses a row whose stripe_livemode differs from the deployment
//      mode (outcome 'live_mode_blocked', the historical enum name for
//      the mode-mismatch refusal; renaming it is an API change). The
//      Stripe key/env gate remains the platform-level brace.
//   2. Loads the attempt row. Verifies studio scope (the action
//      layer is responsible for resolving studio_id from the
//      authenticated practitioner; this helper additionally re-
//      checks that the row belongs to that studio).
//   3. Validates eligibility:
//      * status = 'succeeded'
//      * stripe_livemode = false (defence in depth)
//      * stripe_charge_id is not null
//      * stripe_payment_intent_id is not null (PaymentIntent
//        flow; refund must reference the Charge id directly)
//      * charged_at is not null
//      * refund_status is null OR refund_status = 'failed'
//        (failed refunds may be retried; succeeded refunds and
//        in-flight refunds are refused)
//      * amount_cents > 0
//   4. Atomically claims the refund slot via a conditional UPDATE
//      matching the eligibility predicates. Sets refund_status =
//      'pending_stripe', refund_idempotency_key (deterministic),
//      refund_amount_cents (v1: equals amount_cents), refund_
//      initiated_by_practitioner_id, refund_internal_note,
//      refunded_at = null (cleared in case of a prior failed
//      attempt), stripe_refund_id = null, refund_failure_code =
//      null, refund_failure_message_safe = null. The claim is the
//      only place that goes null/failed -> pending_stripe.
//   5. Calls the Stripe refunds SDK (refund creation) with
//      {charge, amount, metadata} + {stripeAccount, idempotencyKey}.
//      The call site is below; this docblock deliberately does NOT
//      repeat the SDK access verbatim because the gate script
//      counts substring occurrences and PR #178's allowlist is
//      exactly one. The connected-account
//      context is the studio's stripe_account_id. The
//      deterministic idempotency key is hone:payment_refund:
//      <attemptId>:v1 so a network-retry produces the same key
//      and Stripe's 24-hour replay catches the duplicate. No
//      application_fee_amount. No transfer reversal (Connect
//      'direct charge' mode does not require reverse_transfer for
//      the studio-as-MoR posture).
//   6. Writes the outcome onto the same row:
//        success -> refund_status='succeeded', stripe_refund_id,
//                    refunded_at = now()
//        failure (terminal Stripe error) -> refund_status='failed',
//                    refund_failure_code, refund_failure_message_safe
//        unknown (network error / no response after claim) ->
//                    leaves refund_status='pending_stripe'; records
//                    a critical ops_alert with the deterministic
//                    idempotency key so a future reconciliation can
//                    safely re-query Stripe for that key.
//
// What this helper DOES NOT do
// ----------------------------
//   * No new PaymentIntent / SetupIntent / Charge create call.
//   * No live mode. The function refuses immediately.
//   * No automatic refund triggered by anything other than a
//     practitioner click via the action layer.
//   * No webhook reconciliation. The row's refund_status reflects
//     the helper's own outcome, not a webhook-driven flip.
//     A future PR may add charge.refunded handling; today the
//     refund row's status is the source of truth.
//   * No partial refund. v1 sets refund_amount_cents = amount_cents
//     always. The CHECK refund_amount_cents <= amount_cents leaves
//     room for a later partial-refund PR to write a smaller
//     value without migration.
//   * No multiple refunds per attempt. The partial unique on
//     stripe_refund_id (migration 0078) enforces 1 per attempt.
//   * No client portal refund UI. Refunds are practitioner-only.
//   * No SMS, no email refund receipt. (A future PR may add a
//     reason-agnostic refund receipt mirroring PR #175.)
//   * No DML against manual_fee_charge_attempts.
//   * No RLS relaxation.

const FAILURE_CODE_MAX = 100;
// Mode-mismatch refusal (PR C): fires when the ROW's stripe_livemode does
// not equal the deployment mode. The old wording falsely claimed live
// refunds were disabled; live refunds are real (proven in the controlled
// live test). Mirrors payment-receipt.ts's mode-mismatch wording.
const MODE_MISMATCH_MESSAGE =
  "This payment's mode does not match the current deployment mode.";
const ROUTE = "lib/billing/payment-refund:refundPaymentChargeAttempt";

function buildRefundIdempotencyKey(attemptId: string): string {
  return `hone:payment_refund:${attemptId}:v1`;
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

function sanitizeInternalNote(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  // Migration 0078 caps this at 500.
  return trimmed.replace(/\s+/g, " ").slice(0, 500);
}

export type PaymentRefundResult =
  | {
      ok: true;
      outcome: "succeeded";
      stripeRefundId: string;
      refundedAt: string;
      refundAmountCents: number;
    }
  | {
      ok: false;
      outcome:
        | "live_mode_blocked"
        | "not_found"
        | "not_authorized"
        | "not_succeeded"
        | "missing_charge_id"
        | "missing_payment_intent_id"
        | "missing_charged_at"
        | "already_refunded"
        | "refund_in_flight"
        | "amount_invalid"
        | "claim_lost"
        | "failed"
        | "needs_manual_review"
        | "database_error";
      message: string;
      failureCode?: string | null;
    };

type AttemptRow = {
  id: string;
  studio_id: string;
  client_id: string;
  charge_reason: string;
  status: string;
  stripe_livemode: boolean;
  stripe_account_id: string | null;
  stripe_customer_id: string | null;
  stripe_payment_intent_id: string | null;
  stripe_charge_id: string | null;
  amount_cents: number;
  currency: string;
  charged_at: string | null;
  refund_status: string | null;
  refund_amount_cents: number | null;
  refunded_at: string | null;
  stripe_refund_id: string | null;
  stripe_refund_status: string | null;
  stripe_refund_event_created: number | null;
  stripe_refund_event_id: string | null;
};

export async function refundPaymentChargeAttempt(args: {
  attemptId: string;
  studioId: string;
  practitionerId: string;
  internalNote?: string | null;
}): Promise<PaymentRefundResult> {
  // ============================================================
  // 1. PR #323: the `inferStripeLivemode()` dormancy early-return was removed to
  //    make refunds live-CAPABLE. Live refunds stay gated by the env/key layer
  //    (getStripe() throws on sk_live_ unless STRIPE_ALLOW_LIVE_MODE === "true").
  //    The row-mode consistency guard below now compares against the current
  //    deployment mode instead of a hardcoded false.
  // ============================================================
  const livemode = inferStripeLivemode();

  const admin = createAdminClient();

  // ============================================================
  // 2. Load the attempt. The action layer has already resolved
  //    studioId from the practitioner; we re-check scope here so
  //    a stale URL or a malicious attemptId from another studio
  //    cannot pass the gate.
  // ============================================================
  const { data: rawRow, error: loadErr } = await admin
    .from("payment_charge_attempts")
    .select(
      "id, studio_id, client_id, charge_reason, status, stripe_livemode, stripe_account_id, stripe_customer_id, stripe_payment_intent_id, stripe_charge_id, amount_cents, currency, charged_at, refund_status, refund_amount_cents, refunded_at, stripe_refund_id, stripe_refund_status, stripe_refund_event_created, stripe_refund_event_id",
    )
    .eq("id", args.attemptId)
    .maybeSingle();
  if (loadErr) {
    logInternal("payment_refund_load_failed", {
      attemptId: args.attemptId,
      code: dbErrorCode(loadErr),
    });
    return {
      ok: false,
      outcome: "database_error",
      message: "We could not load this charge to refund it. Please try again.",
    };
  }
  const attempt = rawRow as AttemptRow | null;
  if (!attempt) {
    return {
      ok: false,
      outcome: "not_found",
      message: "Charge not found.",
    };
  }
  if (attempt.studio_id !== args.studioId) {
    return {
      ok: false,
      outcome: "not_authorized",
      message: "Charge does not belong to this studio.",
    };
  }

  // ============================================================
  // 2b. Owner-only re-check, defense in depth (PR #296). Refund
  //     INITIATION is owner-only and is already gated in BOTH action
  //     callers (refundPaymentChargeAttemptAction, refundFeeAttemptAction).
  //     Re-verify it HERE so a FUTURE caller that reaches this helper
  //     without the action-layer gate still cannot move money out as a
  //     non-owner. The actor is scoped to the same studio as the resolved
  //     studioId; this runs BEFORE the claim UPDATE and the Stripe refund.
  //     Reads only the existing practitioners.role column, no schema change.
  // ============================================================
  const { data: actorRow, error: actorErr } = await admin
    .from("practitioners")
    .select("role")
    .eq("id", args.practitionerId)
    .eq("studio_id", args.studioId)
    .eq("active", true)
    .maybeSingle();
  if (actorErr || !actorRow || actorRow.role !== "owner") {
    // Safe IDs + event name only, no client name/email/phone, no health/
    // treatment data, no Stripe secret or raw payload.
    logInternal("payment_refund_helper_not_owner", {
      attemptId: args.attemptId,
      studioId: args.studioId,
      practitionerId: args.practitionerId,
      actorLoadError: actorErr ? dbErrorCode(actorErr) : null,
    });
    return {
      ok: false,
      outcome: "not_authorized",
      message: "Only the studio owner can issue a refund.",
    };
  }

  // ============================================================
  // 3. Eligibility predicates. Each branch returns a distinct
  //    outcome so the action layer + UI can render the precise
  //    reason. Test-mode invariants enforced even though the
  //    DB CHECK already guarantees stripe_livemode=false.
  // ============================================================
  if (attempt.status !== "succeeded") {
    return {
      ok: false,
      outcome: "not_succeeded",
      message: "Only a succeeded charge can be refunded.",
    };
  }
  // Mode-consistency: the row's mode must match the deployment mode.
  if (attempt.stripe_livemode !== livemode) {
    return {
      ok: false,
      outcome: "live_mode_blocked",
      message: MODE_MISMATCH_MESSAGE,
    };
  }
  if (!attempt.stripe_charge_id) {
    return {
      ok: false,
      outcome: "missing_charge_id",
      message: "This charge has no Stripe charge id and cannot be refunded.",
    };
  }
  if (!attempt.stripe_customer_id) {
    return { ok: false, outcome: "needs_manual_review", message: "The original payment customer is not recorded. The studio owner must reconcile this payment before refunding it." };
  }
  if (!attempt.stripe_payment_intent_id) {
    return {
      ok: false,
      outcome: "missing_payment_intent_id",
      message: "This charge has no Stripe payment intent id.",
    };
  }
  if (!attempt.charged_at) {
    return {
      ok: false,
      outcome: "missing_charged_at",
      message: "This charge has no charged-at timestamp.",
    };
  }
  if (!attempt.amount_cents || attempt.amount_cents <= 0) {
    return {
      ok: false,
      outcome: "amount_invalid",
      message: "Charge amount is not eligible for refund.",
    };
  }
  if (attempt.refund_status === "succeeded") {
    return {
      ok: false,
      outcome: "already_refunded",
      message: "This charge has already been refunded.",
    };
  }
  if (attempt.refund_status === "pending_stripe") {
    return {
      ok: false,
      outcome: "refund_in_flight",
      message:
        "A refund is already in flight for this charge. Wait a moment and refresh.",
    };
  }
  // Actual provider evidence needs governed reconciliation/new generation,
  // never a reset of its object identity or signed chronology. Legacy local
  // failure without any provider object/evidence retains its existing retry.
  if (attempt.stripe_refund_id !== null || attempt.stripe_refund_status !== null
      || attempt.stripe_refund_event_created !== null || attempt.stripe_refund_event_id !== null) {
    return { ok: false, outcome: "needs_manual_review", message: "A refund outcome is already recorded for this payment. The studio owner must review it before starting another refund." };
  }
  if (!attempt.stripe_account_id) {
    return {
      ok: false,
      outcome: "database_error",
      message: "Charge has no connected Stripe account.",
    };
  }

  // ============================================================
  // 4. Atomic claim. Conditional UPDATE matching the same
  //    predicates a second click would also pass; only one row
  //    will be returned. Loser of the race sees claim_lost and
  //    the UI re-reads to surface the in-flight / succeeded
  //    state. The claim establishes the row's
  //    refund_idempotency_key BEFORE any Stripe call so a
  //    network-retry can use the same key.
  // ============================================================
  // HON-90 (Codex P1): the Stripe client is resolved BEFORE the claim. Resolving it reads the studio's jurisdiction, and a transient failure there
  // AFTER the claim had saved refund_status='pending_stripe' left a refund that was never sent and could never be retried (every retry saw
  // refund_in_flight). Nothing is claimed yet, so a failure here is a plain, retryable refusal.
  let stripe: Awaited<ReturnType<typeof getSessionPaymentStripe>>;
  try {
    stripe = await getSessionPaymentStripe(args.studioId, "existing_account", { accountId: attempt.stripe_account_id, livemode: attempt.stripe_livemode });
  } catch (err) {
    logInternal("payment_refund_stripe_client_unavailable", { attemptId: attempt.id, errorClass: err instanceof Error ? err.name : "unknown" });
    // A payment taken through a previous Stripe connection is not retryable: say so, truthfully (fixed sentence, no ids).
    if (err instanceof StripePlatformUnavailableError && err.reason === "account_mismatch") {
      return { ok: false, outcome: "database_error", message: ACCOUNT_MISMATCH_MESSAGE };
    }
    return {
      ok: false,
      outcome: "database_error",
      message: "The refund could not be started. Nothing was changed; try again in a moment.",
    };
  }
  const idempotencyKey = buildRefundIdempotencyKey(attempt.id);
  const refundAmountCents = attempt.amount_cents;
  const { data: claimedRows, error: claimErr } = await admin
    .from("payment_charge_attempts")
    .update({
      refund_status: "pending_stripe",
      refund_idempotency_key: idempotencyKey,
      refund_amount_cents: refundAmountCents,
      refund_initiated_by_practitioner_id: args.practitionerId,
      refund_internal_note: sanitizeInternalNote(args.internalNote),
      refund_failure_code: null,
      refund_failure_message_safe: null,
      refunded_at: null,
    })
    .eq("id", attempt.id)
    .eq("studio_id", args.studioId)
    .eq("status", "succeeded")
    .eq("stripe_livemode", livemode)
    .or("refund_status.is.null,refund_status.eq.failed")
    // Recheck under the row UPDATE if a signed result arrived after the read.
    .is("stripe_refund_id", null)
    .is("stripe_refund_status", null)
    .is("stripe_refund_event_created", null)
    .is("stripe_refund_event_id", null)
    // RECIPROCAL WITH THE RECEIPT CLAIM. A refund may not start while a receipt
    // send holds the row.
    //
    // THE ONE-DIRECTION FIX WAS NOT ENOUGH. The automatic receipt claim requires
    // `refund_status IS NULL`, which closes REFUND-FIRST: a refund in flight makes
    // the receipt claim match zero rows. RECEIPT-FIRST stayed open, because this
    // claim filtered refund_status, status and mode but never receipt_status -- so
    // a receipt claim could win, and this UPDATE could then set
    // `pending_stripe` while that receipt was still rendering its PDF, and the
    // client received a receipt for a charge already being refunded.
    //
    // AN EXPLICIT ADMISSIBLE SET, NOT `!= 'sending'`. Fail-closed: a state nobody
    // has thought about yet is refused rather than admitted.
    //
    //   NULL    no receipt activity                      -> refund allowed
    //   sent    receipt completed                        -> refund allowed
    //   failed  not currently dispatching                -> refund allowed
    //   sending in flight, or ambiguous and deliberately
    //           held (see payment-receipt.ts)            -> refund REFUSED
    //
    // SAME ROW IS THE WHOLE MECHANISM. Both claims are conditional UPDATEs on this
    // one row, so Postgres serializes them: whichever transitions first makes the
    // other re-evaluate against the new state and affect zero rows. No advisory
    // lock, no owner column, no migration -- and deliberately NOT a long
    // transaction spanning the Stripe or email network calls, which is not what
    // serializes anything here.
    .or("receipt_status.is.null,receipt_status.eq.sent,receipt_status.eq.failed")
    .select("id");
  if (claimErr) {
    logInternal("payment_refund_claim_failed", {
      attemptId: attempt.id,
      code: dbErrorCode(claimErr),
    });
    return {
      ok: false,
      outcome: "database_error",
      message: "We could not start the refund. Please try again.",
    };
  }
  if (!claimedRows || claimedRows.length === 0) {
    // The loser of the row transition. Two concurrent refund clicks produce this,
    // and so does a RECEIPT SEND holding the row -- which is why the copy no
    // longer names a refund as the only possible competitor. Saying "another
    // refund attempt is in flight" when the competitor is a receipt would send a
    // practitioner looking for a refund that does not exist.
    //
    // It stays deliberately vague about which operation won: the internal state
    // is not the practitioner's problem, and "refresh and try again" is the same
    // correct action either way.
    return {
      ok: false,
      outcome: "claim_lost",
      message:
        "This payment changed while the refund was starting. Refresh to review its current refund and receipt status before trying again.",
    };
  }

  // ============================================================
  // 5. Stripe refund. Connect direct-charge mode passes the
  //    studio's connected account context. v1 always refunds the
  //    full amount; the schema's CHECK leaves room for a later
  //    partial-refund PR to send a smaller amount.
  //    Metadata records the Hone identity tuple + charge reason
  //    + environment=test so an operator triaging the Stripe
  //    dashboard can find the source row.
  //    Idempotency key is keyed on the attempt id so a Stripe
  //    SDK retry / a same-Stripe-keyed redelivery cannot produce
  //    a second refund object.
  // ============================================================
  let refund: Stripe.Refund | null = null;
  try {
    refund = await stripe.refunds.create(
      {
        charge: attempt.stripe_charge_id,
        amount: refundAmountCents,
        metadata: {
          hone_payment_charge_attempt_id: attempt.id,
          hone_studio_id: attempt.studio_id,
          hone_client_id: attempt.client_id,
          hone_charge_reason: attempt.charge_reason,
          hone_environment: livemode ? "live" : "test",
        },
      },
      {
        stripeAccount: attempt.stripe_account_id,
        idempotencyKey,
      },
    );
  } catch (err) {
    // Distinguish a terminal Stripe error (StripeError with code +
    // message) from a network / unknown error. Terminal errors
    // can be classified; network errors leave the row pending so
    // a manual reconciliation can re-query Stripe with the
    // deterministic idempotency key.
    // HON-11: only a DEFINITIVE refusal is terminal. A connection or API
    // error may mean Stripe processed the request, so it falls through to
    // the unknown-outcome path below (row stays pending_stripe).
    if (
      err instanceof Stripe.errors.StripeError &&
      isDefinitiveStripeRefusal(err)
    ) {
      const code = sanitizeFailureCode(err.code ?? err.type);
      const safeMessage = "Stripe refused this refund.";
      const { data: failedRows, error: writeFailedErr } = await admin
        .from("payment_charge_attempts")
        .update({
          refund_status: "failed",
          refund_failure_code: code,
          refund_failure_message_safe: safeMessage,
          refunded_at: null,
        })
        .eq("id", attempt.id)
        .eq("studio_id", attempt.studio_id)
        .eq("stripe_livemode", attempt.stripe_livemode)
        .eq("refund_status", "pending_stripe")
        .is("stripe_refund_id", null)
        .is("stripe_refund_status", null)
        .is("stripe_refund_event_created", null)
        .is("stripe_refund_event_id", null)
        .select("id");
      // PR #263: a zero-row update (no matching pending_stripe row)
      // persisted nothing even though Stripe terminally refused the
      // refund. Treat it like a write error so the failed outcome is
      // never silently dropped.
      const failedWriteZeroRows =
        !writeFailedErr && (!failedRows || failedRows.length === 0);
      if (writeFailedErr || failedWriteZeroRows) {
        logInternal("payment_refund_write_failed_outcome_failed", {
          attemptId: attempt.id,
          code: dbErrorCode(writeFailedErr),
          zeroRows: failedWriteZeroRows,
        });
        await recordOpsAlert({
          severity: "critical",
          event: "payment_refund_failed_write_failed",
          message:
            "Stripe refund returned a terminal error, but Hone could not stamp the failed outcome on the attempt row (DB error or zero-row update). Manual reconciliation required.",
          studioId: attempt.studio_id,
          clientId: attempt.client_id,
          route: ROUTE,
          safeDetails: {
            attempt_id: attempt.id,
            charge_reason: attempt.charge_reason,
            stripe_charge_id: attempt.stripe_charge_id,
            stripe_failure_code: code,
            db_code: writeFailedErr?.code ?? null,
            zero_rows: failedWriteZeroRows,
          },
        });
        return { ok: false, outcome: "needs_manual_review", message: "The refund outcome changed or could not be saved. The studio owner will reconcile it." };
      }
      await recordOpsAlert({
        severity: "warning",
        event: "payment_refund_failed",
        message:
          "Stripe refused the refund. The attempt row carries the sanitised failure code and message.",
        studioId: attempt.studio_id,
        clientId: attempt.client_id,
        route: ROUTE,
        safeDetails: {
          attempt_id: attempt.id,
          charge_reason: attempt.charge_reason,
          stripe_charge_id: attempt.stripe_charge_id,
          stripe_failure_code: code,
        },
      });
      return {
        ok: false,
        outcome: "failed",
        message: safeMessage,
        failureCode: code,
      };
    }

    // Non-Stripe error (network, timeout, etc.). The row stays
    // pending_stripe; an operator reconciliation can re-query
    // Stripe using the deterministic idempotency key. The
    // critical ops_alert is the operator's wake-up signal.
    const safeMessage = "Refund Stripe call did not return a response.";
    logInternal("payment_refund_stripe_unknown_outcome", {
      attemptId: attempt.id,
      message: safeMessage,
    });
    await recordOpsAlert({
      severity: "critical",
      event: "payment_refund_stripe_unknown_outcome",
      message:
        "Stripe refund call did not return a clear outcome. The attempt row remains in refund_status='pending_stripe' until reconciled with the deterministic idempotency key.",
      studioId: attempt.studio_id,
      clientId: attempt.client_id,
      route: ROUTE,
      safeDetails: {
        attempt_id: attempt.id,
        charge_reason: attempt.charge_reason,
        stripe_charge_id: attempt.stripe_charge_id,
        refund_idempotency_key: idempotencyKey,
      },
    });
    return {
      ok: false,
      outcome: "needs_manual_review",
      message:
        "We did not get a clear response from Stripe. Refresh in a few minutes. Do not retry until the result is confirmed.",
    };
  }

  // ============================================================
  // 6. Success path. Stamp refund_status='succeeded', the Stripe
  //    refund id, and refunded_at. The DB UPDATE matches on
  //    refund_status='pending_stripe' so a concurrent
  //    reconciliation cannot overwrite a row that's already been
  //    handled.
  // ============================================================
  if (!refund) {
    // Defensive. Stripe SDK contract should mean refund is set
    // here, but the type allows null. Treat as unknown outcome.
    await recordOpsAlert({
      severity: "critical",
      event: "payment_refund_stripe_returned_null",
      message:
        "Stripe refund call returned null without throwing. Attempt row stays pending until reconciled.",
      studioId: attempt.studio_id,
      clientId: attempt.client_id,
      route: ROUTE,
      safeDetails: {
        attempt_id: attempt.id,
        refund_idempotency_key: idempotencyKey,
      },
    });
    return {
      ok: false,
      outcome: "needs_manual_review",
      message:
        "We did not get a clear response from Stripe. Refresh in a few minutes.",
    };
  }

  // PAY-CCY-01. The refund Stripe made must be the refund Hone asked for: the
  // claimed amount, in the attempt's own prepared currency. Stripe derives a
  // refund's currency from the charge, so a different currency means the
  // charge id on this row is not the prepared charge. Recording `succeeded`
  // would then say this payment was returned when different money was. The
  // row stays `pending_stripe`, the same unresolved state an unclear Stripe
  // answer leaves above, and the operator reconciles it.
  {
    const prepared = {
      amountCents: refundAmountCents,
      currency: attempt.currency,
    };
    const provider = { amount: refund.amount, currency: refund.currency };
    const money = compareProviderMoney(prepared, provider);
    if (!money.ok) {
      logInternal("payment_refund_provider_money_mismatch", {
        attemptId: attempt.id,
        stripeRefundId: refund.id,
        mismatches: money.mismatches,
      });
      await recordOpsAlert({
        severity: "critical",
        event: "payment_refund_provider_money_mismatch",
        message:
          "Stripe returned a refund whose amount or currency does not equal the claimed refund of the prepared attempt. Hone did NOT record it as succeeded; the row stays refund_status='pending_stripe'. Manual reconciliation required.",
        studioId: attempt.studio_id,
        clientId: attempt.client_id,
        route: ROUTE,
        safeDetails: {
          attempt_id: attempt.id,
          charge_reason: attempt.charge_reason,
          stripe_charge_id: attempt.stripe_charge_id,
          stripe_refund_id: refund.id,
          ...providerMoneyMismatchDetails(prepared, provider, money.mismatches),
        },
      });
      return {
        ok: false,
        outcome: "needs_manual_review",
        message:
          "Stripe's refund does not match this payment, so Hone did not record it. The studio owner will reconcile this.",
      };
    }
  }

  const providerCharge = typeof refund.charge === "string" ? refund.charge : refund.charge?.id;
  const providerIntent = typeof refund.payment_intent === "string" ? refund.payment_intent : refund.payment_intent?.id;
  const refundCustomer = "customer" in refund ? refund.customer : undefined;
  const providerCustomer = refundCustomer === undefined ? attempt.stripe_customer_id
    : typeof refundCustomer === "string" ? refundCustomer
      : refundCustomer && typeof refundCustomer === "object" && "id" in refundCustomer && typeof refundCustomer.id === "string" ? refundCustomer.id : null;
  if (typeof refund.id !== "string" || refund.id.trim().length === 0 ||
      typeof attempt.stripe_charge_id !== "string" || attempt.stripe_charge_id.trim().length === 0 ||
      typeof attempt.stripe_payment_intent_id !== "string" || attempt.stripe_payment_intent_id.trim().length === 0 ||
      providerCharge !== attempt.stripe_charge_id || providerIntent !== attempt.stripe_payment_intent_id || providerCustomer !== attempt.stripe_customer_id) {
    try {
      await recordOpsAlert({
        severity: "critical", event: "payment_refund_provider_identity_mismatch",
        message: "Provider refund does not match the original charge/payment intent. Hone retained the unresolved claim without recording completion.",
        studioId: attempt.studio_id, clientId: attempt.client_id, route: ROUTE,
        safeDetails: { attempt_id: attempt.id, stripe_refund_id: typeof refund.id === "string" ? refund.id : null },
      });
    } catch {
      // Preserve deployed identity refusal when its diagnostic sink fails.
    }
    return { ok: false, outcome: "needs_manual_review", message: "The refund response could not be matched to this payment. The studio owner will reconcile it." };
  }
  // Owner998 union: preserve the locked observation/status/provenance path,
  // but recognize only the SAME complete durable refund when a signed callback
  // beats this older action response. Never hide an RPC error or other refusal.
  async function verifiedSavedRefundTimestamp(original: AttemptRow, refundId: string): Promise<string | null> {
    try {
      const { data: saved, error: savedError } = await admin
        .from("payment_charge_attempts")
        .select("id,studio_id,client_id,charge_reason,status,stripe_livemode,stripe_account_id,stripe_customer_id,stripe_payment_intent_id,stripe_charge_id,amount_cents,currency,charged_at,refund_status,refund_amount_cents,refunded_at,stripe_refund_id,refund_failure_code,refund_failure_message_safe")
        .eq("id", original.id)
        .eq("studio_id", original.studio_id)
        .maybeSingle();
      if (!savedError && saved &&
        original.stripe_account_id && original.stripe_customer_id &&
        original.stripe_payment_intent_id && original.stripe_charge_id && refundId &&
        saved.id === original.id && saved.studio_id === original.studio_id &&
        saved.client_id === original.client_id && saved.charge_reason === original.charge_reason &&
        saved.status === "succeeded" && saved.stripe_livemode === original.stripe_livemode &&
        saved.stripe_account_id === original.stripe_account_id &&
        saved.stripe_customer_id === original.stripe_customer_id &&
        saved.stripe_payment_intent_id === original.stripe_payment_intent_id &&
        saved.stripe_charge_id === original.stripe_charge_id &&
        saved.amount_cents === original.amount_cents && saved.currency === original.currency &&
        saved.charged_at === original.charged_at &&
        saved.refund_status === "succeeded" && saved.stripe_refund_id === refundId &&
        saved.refund_amount_cents === refundAmountCents && refundAmountCents === saved.amount_cents &&
        typeof saved.refunded_at === "string" && Number.isFinite(Date.parse(saved.refunded_at)) &&
        saved.refund_failure_code === null && saved.refund_failure_message_safe === null) {
        return saved.refunded_at;
      }
    } catch {
      // An unreadable row remains unresolved; never expose a private read error.
    }
    return null;
  }

  const { data: observationRows, error: observationError } = await admin.rpc("reconcile_bound_payment_event", {
    p_attempt_id: attempt.id,
    p_event_id: `refund-observation:${refund.id}`,
    p_event_type: "refund.observed",
    p_studio_id: attempt.studio_id,
    p_stripe_account_id: attempt.stripe_account_id,
    p_livemode: attempt.stripe_livemode,
    p_object: {
      evidence_kind: "action_response",
      customer_id: attempt.stripe_customer_id,
      payment_intent_id: providerIntent,
      charge_id: providerCharge,
      amount_cents: attempt.amount_cents,
      currency: attempt.currency,
      refund_id: refund.id,
      refund_amount_cents: refund.amount,
      refund_currency: refund.currency,
      refund_charge_id: providerCharge,
      refund_status: refund.status,
    },
  });
  const observation = (Array.isArray(observationRows) ? observationRows[0] : observationRows) as { result?: string } | null;
  if (!observationError && observation?.result === "stale_observation") {
    const callbackTimestamp = await verifiedSavedRefundTimestamp(attempt, refund.id);
    if (callbackTimestamp) {
      return { ok: true, outcome: "succeeded", stripeRefundId: refund.id,
        refundedAt: callbackTimestamp, refundAmountCents };
    }
  }
  if (observationError || !["reconciled", "already_refunded", "refund_pending", "refund_failed"].includes(observation?.result ?? "")) {
    try {
      await recordOpsAlert({
        severity: "critical", event: "payment_refund_outcome_write_refused",
        message: "Provider refund observation could not be persisted by the bound payment command. Manual reconciliation required.",
        studioId: attempt.studio_id, clientId: attempt.client_id, route: ROUTE,
        safeDetails: { attempt_id: attempt.id, stripe_refund_id: refund.id, result: observation?.result ?? null },
      });
    } catch {
      // A diagnostic failure cannot complete or rearm an unresolved refund.
      // Preserve the pending claim and the same truthful manual-review result.
    }
    return { ok: false, outcome: "needs_manual_review", message: "The refund outcome could not be saved. The studio owner will reconcile it." };
  }
  if (observation?.result === "refund_pending") {
    return { ok: false, outcome: "needs_manual_review", message: "Stripe has not completed the refund. Refresh later; the studio owner may need to review it." };
  }
  if (observation?.result === "refund_failed") {
    return { ok: false, outcome: "failed", failureCode: `provider_refund_${refund.status}`, message: "Stripe did not complete the refund. The studio owner can review the payment before retrying." };
  }
  // Read the timestamp actually committed by the command; never invent a local
  // completion time after a refused/missing write or a concurrent event.
  const refundedAtIso = await verifiedSavedRefundTimestamp(attempt, refund.id);
  if (!refundedAtIso) {
    return { ok: false, outcome: "needs_manual_review", message: "The saved refund could not be confirmed. The studio owner will reconcile it." };
  }

  return {
    ok: true,
    outcome: "succeeded",
    stripeRefundId: refund.id,
    refundedAt: refundedAtIso,
    refundAmountCents,
  };
}
