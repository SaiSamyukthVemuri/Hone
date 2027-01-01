"use server";

import { expireStalePreparedCharges } from "@/lib/billing/prepared-charge-expiry";
import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import {
  getManualFeeChargeEligibility,
  MANUAL_FEE_INTERNAL_NOTE_MAX_LENGTH,
  type ManualFeeChargeType,
} from "@/lib/billing/manual-fee-eligibility";
import { isManualFeeChargeReason } from "@/lib/billing/manual-fee-types";
import { checkDisplayedCurrency } from "@/lib/billing/payment-jurisdiction";
import { runSessionPaymentCharge } from "@/lib/billing/session-payment-charge";
import { closeDeclinedFeeAttempt } from "@/lib/billing/close-declined-fee-attempt";
import {
  autoSendReceiptAfterCharge,
  type AutoReceiptOutcome,
} from "@/lib/billing/auto-payment-receipt";
import { ONE_FEE_PER_APPOINTMENT_MESSAGE } from "@/lib/billing/manual-fee-one-per-appointment";
import { oneFeeExecuteVerdict } from "@/lib/billing/manual-fee-execute-guard";
import { liveChargeReasonBlockMessage } from "@/lib/billing/live-charge-reason-allowlist";
import { dbErrorCode, thrownErrorClass } from "@/lib/logging/error-class";

export type PrepareManualFeeChargeResult =
  | { ok: true; attemptId: string }
  | { ok: false; error: string; blockingReasons?: string[] };

const GENERIC_PRACTITIONER_ERROR =
  "We couldn't prepare this fee charge. Please refresh and try again.";
const NOT_AUTHORIZED_ERROR =
  "You don't have permission to prepare a fee charge for this appointment.";
const OWNER_ONLY_REFUND_ERROR =
  "Only the studio owner can issue a refund.";
const NOTE_REQUIRED_ERROR =
  "Add an internal note explaining the reason for this charge.";
const NOTE_TOO_LONG_ERROR =
  `Internal note must be under ${MANUAL_FEE_INTERNAL_NOTE_MAX_LENGTH} characters.`;
const INVALID_CHARGE_TYPE_ERROR =
  "Pick a charge type before preparing the fee charge.";
const DUPLICATE_ATTEMPT_ERROR =
  "A fee charge is already prepared for this appointment.";

function logInternal(event: string, detail: unknown) {
  try {
    safeLog.error(
      JSON.stringify({
        event,
        detail,
        timestamp: new Date().toISOString(),
      }),
    );
  } catch {
    safeLog.error(event, detail);
  }
}

const FEE_CURRENCY_CHANGED_ERROR =
  "The currency shown for this fee no longer matches the studio's verified currency. Refresh the page, check the amount and currency, and try again.";
const FEE_CURRENCY_UNVERIFIED_ERROR =
  "The currency of this fee could not be verified, so it was not run. Refresh the page and try again.";

function strOrEmpty(v: FormDataEntryValue | null): string {
  return typeof v === "string" ? v.trim() : "";
}

function isManualFeeChargeType(v: string): v is ManualFeeChargeType {
  return v === "late_cancel" || v === "no_show";
}

export async function prepareManualFeeChargeAction(
  formData: FormData,
): Promise<PrepareManualFeeChargeResult> {
  let practitionerId: string;
  let studioId: string;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (practitioner.role !== "owner") throw new Error("owner_only");
    practitionerId = practitioner.id;
    studioId = studio.id;
  } catch {
    logInternal("manual_fee_prepare_auth_failed", {});
    return { ok: false, error: NOT_AUTHORIZED_ERROR };
  }

  const appointmentId = strOrEmpty(formData.get("appointment_id"));
  const rawChargeType = strOrEmpty(formData.get("charge_type"));
  const internalNote = strOrEmpty(formData.get("internal_note"));

  if (!appointmentId) {
    return { ok: false, error: GENERIC_PRACTITIONER_ERROR };
  }
  if (!rawChargeType || !isManualFeeChargeType(rawChargeType)) {
    return { ok: false, error: INVALID_CHARGE_TYPE_ERROR };
  }
  if (internalNote.length === 0) {
    return { ok: false, error: NOTE_REQUIRED_ERROR };
  }
  if (internalNote.length > MANUAL_FEE_INTERNAL_NOTE_MAX_LENGTH) {
    return { ok: false, error: NOTE_TOO_LONG_ERROR };
  }

  await expireStalePreparedCharges(createAdminClient(), { studioId, appointmentId, chargeReason: rawChargeType === "no_show" ? "no_show_fee" : "late_cancellation_fee" });
  const eligibility = await getManualFeeChargeEligibility({
    studioId,
    appointmentId,
    chargeType: rawChargeType,
  });
  if (!eligibility.eligible) {
    return {
      ok: false,
      error:
        "This appointment is not eligible for a fee charge right now.",
      blockingReasons: eligibility.blockingReasons,
    };
  }

  if (
    checkDisplayedCurrency(
      eligibility.currency,
      strOrEmpty(formData.get("expected_currency")),
    ) !== "ok"
  ) {
    return { ok: false, error: FEE_CURRENCY_CHANGED_ERROR };
  }

  const clientId = eligibility.client.id;

  const admin = createAdminClient();
  const { data: cardRow } = await admin
    .from("client_payment_methods")
    .select("id, stripe_account_id, stripe_customer_id, stripe_payment_method_id")
    .eq("id", eligibility.cardPaymentMethodId)
    .eq("studio_id", studioId)
    .maybeSingle();
  if (!cardRow) {
    return { ok: false, error: GENERIC_PRACTITIONER_ERROR };
  }
  const chargeReason =
    rawChargeType === "no_show" ? "no_show_fee" : "late_cancellation_fee";
  const { data: inserted, error: insertErr } = await admin
    .from("payment_charge_attempts")
    .insert({
      studio_id: studioId,
      appointment_id: appointmentId,
      client_id: clientId,
      created_by_practitioner_id: practitionerId,
      charge_reason: chargeReason,
      amount_cents: eligibility.amountCents,
      calc_mode: eligibility.feeBasis.calcMode,
      basis_cents: eligibility.feeBasis.basisCents,
      percent_bp: eligibility.feeBasis.percentBp,
      currency: eligibility.currency,
      status: "ready",
      stripe_livemode: inferStripeLivemode(),
      client_payment_method_id: eligibility.cardPaymentMethodId,
      card_authorization_signature_id:
        eligibility.cardAuthorizationSignatureId,
      stripe_account_id: cardRow.stripe_account_id,
      stripe_customer_id: cardRow.stripe_customer_id,
      stripe_payment_method_id: cardRow.stripe_payment_method_id,
      appointment_policy_acknowledgement_id:
        eligibility.policyAcknowledgementId,
      policy_snapshot_hash: eligibility.policySnapshotHash,
      internal_note: internalNote,
      timing_classification: eligibility.timingClassification,
    })
    .select("id")
    .single();

  if (insertErr) {
    if (insertErr.code === "23505") {
      return {
        ok: false,
        error: String(insertErr.message ?? "").includes("payment_charge_attempts_one_fee_per_appointment_uniq")
          ? ONE_FEE_PER_APPOINTMENT_MESSAGE
          : DUPLICATE_ATTEMPT_ERROR,
      };
    }
    logInternal("manual_fee_prepare_insert_failed", {
      code: dbErrorCode(insertErr),
      appointmentId,
    });
    return { ok: false, error: GENERIC_PRACTITIONER_ERROR };
  }

  revalidatePath(`/calendar/${appointmentId}`);

  return { ok: true, attemptId: inserted.id };
}

export type ChargeManualFeeAttemptResult =
  | {
      ok: true;
      outcome: "succeeded";
      stripePaymentIntentId: string;
      stripeChargeId: string | null;
      receipt?: AutoReceiptOutcome;
    }
  | {
      ok: false;
      outcome:
        | "failed"
        | "needs_manual_review"
        | "blocked"
        | "live_mode_blocked"
        | "lineage_mismatch"
        | "not_found"
        | "not_authorized";
      error: string;
      blockingReasons?: string[];
      failureCode?: string | null;
    };

export async function chargeManualFeeAttemptAction(
  formData: FormData,
): Promise<ChargeManualFeeAttemptResult> {
  let practitionerId: string;
  let studioId: string;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (practitioner.role !== "owner") throw new Error("owner_only");
    practitionerId = practitioner.id;
    studioId = studio.id;
  } catch (err) {
    logInternal("manual_fee_charge_auth_failed", { errorClass: thrownErrorClass(err) });
    return {
      ok: false,
      outcome: "not_authorized",
      error: NOT_AUTHORIZED_ERROR,
    };
  }

  const attemptId = strOrEmpty(formData.get("attempt_id"));
  const confirmCharge = strOrEmpty(formData.get("confirm_charge"));
  if (!attemptId) {
    return {
      ok: false,
      outcome: "not_found",
      error: GENERIC_PRACTITIONER_ERROR,
    };
  }
  if (confirmCharge !== "true") {
    return {
      ok: false,
      outcome: "blocked",
      error:
        "Confirm the charge before running it.",
    };
  }

  const admin = createAdminClient();
  const { data: attemptRow, error: attemptRowError } = await admin
    .from("payment_charge_attempts")
    .select("charge_reason, currency, appointment_id, created_at")
    .eq("id", attemptId)
    .eq("studio_id", studioId)
    .maybeSingle();
  if (attemptRowError || !attemptRow) {
    return {
      ok: false,
      outcome: "not_found",
      error: GENERIC_PRACTITIONER_ERROR,
    };
  }
  {
    const verdict = checkDisplayedCurrency(
      (attemptRow as { currency?: unknown }).currency,
      strOrEmpty(formData.get("expected_currency")),
    );
    if (verdict !== "ok") {
      return {
        ok: false,
        outcome: "blocked",
        error: verdict === "unverified" ? FEE_CURRENCY_UNVERIFIED_ERROR : FEE_CURRENCY_CHANGED_ERROR,
      };
    }
  }
  if (!isManualFeeChargeReason(attemptRow.charge_reason)) {
    return {
      ok: false,
      outcome: "not_found",
      error: GENERIC_PRACTITIONER_ERROR,
    };
  }

  const hold = liveChargeReasonBlockMessage(
    attemptRow.charge_reason,
    inferStripeLivemode(),
    studioId,
  );
  if (hold) {
    return { ok: false, outcome: "blocked", error: hold };
  }

  {
    const oneFee = await oneFeeExecuteVerdict(
      admin,
      {
        id: attemptId,
        studio_id: studioId,
        appointment_id: (attemptRow as { appointment_id?: string | null }).appointment_id ?? null,
        created_at: (attemptRow as { created_at?: string | null }).created_at ?? null,
      },
      inferStripeLivemode(),
      new Date(),
    );
    if (oneFee) {
      return { ok: false, outcome: "blocked", error: oneFee };
    }
  }

  const raw = await runSessionPaymentCharge({
    attemptId,
    studioId,
    practitionerId,
  });
  const result =
    !raw.ok && raw.outcome === "authorization_not_current"
      ? { ...raw, outcome: "blocked" as const }
      : raw;

  revalidatePath("/calendar");

  if (result.ok) {
    const receipt = await autoSendReceiptAfterCharge({
      charge: raw,
      attemptId,
      studioId,
      practitionerId,
    });

    return {
      ok: true,
      outcome: "succeeded",
      stripePaymentIntentId: result.stripePaymentIntentId,
      stripeChargeId: result.stripeChargeId,
      receipt,
    };
  }
  return {
    ok: false,
    outcome:
      result.outcome === "authorization_not_current"
        ? "blocked"
        : result.outcome,
    error: result.message,
    blockingReasons: result.blockingReasons,
    failureCode: result.failureCode ?? null,
  };
}

const CANCEL_REASON_MAX = 500;

export type CancelManualFeeAttemptResult =
  | { ok: true }
  | { ok: false; error: string };

export async function cancelManualFeeChargeAttemptAction(
  formData: FormData,
): Promise<CancelManualFeeAttemptResult> {
  let practitionerId: string;
  let studioId: string;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (practitioner.role !== "owner") throw new Error("owner_only");
    practitionerId = practitioner.id;
    studioId = studio.id;
  } catch (err) {
    logInternal("manual_fee_cancel_auth_failed", { errorClass: thrownErrorClass(err) });
    return { ok: false, error: NOT_AUTHORIZED_ERROR };
  }

  const attemptId = strOrEmpty(formData.get("attempt_id"));
  const reason = strOrEmpty(formData.get("cancelled_reason"));
  if (!attemptId) {
    return { ok: false, error: GENERIC_PRACTITIONER_ERROR };
  }
  if (reason.length === 0) {
    return {
      ok: false,
      error: "Add a short reason before cancelling the prepared fee.",
    };
  }
  if (reason.length > CANCEL_REASON_MAX) {
    return {
      ok: false,
      error: `Reason must be under ${CANCEL_REASON_MAX} characters.`,
    };
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("payment_charge_attempts")
    .update({
      status: "cancelled",
      cancelled_at: new Date().toISOString(),
      cancelled_by_practitioner_id: practitionerId,
      cancelled_reason: reason,
    })
    .eq("id", attemptId)
    .eq("studio_id", studioId)
    .eq("status", "ready")
    .select("id, appointment_id")
    .maybeSingle();
  if (error) {
    logInternal("manual_fee_cancel_update_failed", {
      code: dbErrorCode(error),
      attemptId,
    });
    return { ok: false, error: GENERIC_PRACTITIONER_ERROR };
  }
  if (!data) {
    return {
      ok: false,
      error: "This prepared fee can no longer be cancelled.",
    };
  }

  revalidatePath(`/calendar/${data.appointment_id}`);
  return { ok: true };
}

export type CloseDeclinedFeeAttemptResult = { ok: true } | { ok: false; error: string };

export async function closeDeclinedFeeAttemptAction(
  formData: FormData,
): Promise<CloseDeclinedFeeAttemptResult> {
  let studioId: string;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (practitioner.role !== "owner") throw new Error("owner_only");
    studioId = studio.id;
  } catch (err) {
    logInternal("manual_fee_close_declined_auth_failed", { errorClass: thrownErrorClass(err) });
    return { ok: false, error: NOT_AUTHORIZED_ERROR };
  }
  const attemptId = strOrEmpty(formData.get("attempt_id"));
  if (!attemptId) return { ok: false, error: GENERIC_PRACTITIONER_ERROR };
  const result = await closeDeclinedFeeAttempt({ attemptId, studioId });
  if (!result.ok) return { ok: false, error: result.message };
  if (result.appointmentId) revalidatePath(`/calendar/${result.appointmentId}`);
  return { ok: true };
}

import { sendPaymentChargeReceipt } from "@/lib/billing/payment-receipt";
import { refundPaymentChargeAttempt } from "@/lib/billing/payment-refund";
import { safeLog } from "@/lib/logging/safe-log";

export type FeeReceiptActionResult = { ok: true } | { ok: false; error: string };

export async function sendFeeReceiptAction(
  formData: FormData,
): Promise<FeeReceiptActionResult> {
  let practitionerId: string, studioId: string;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (practitioner.role !== "owner") throw new Error("owner_only");
    practitionerId = practitioner.id;
    studioId = studio.id;
  } catch {
    return { ok: false, error: NOT_AUTHORIZED_ERROR };
  }
  const attemptId = strOrEmpty(formData.get("attempt_id"));
  const appointmentId = strOrEmpty(formData.get("appointment_id"));
  if (!attemptId || !appointmentId) {
    return { ok: false, error: GENERIC_PRACTITIONER_ERROR };
  }
  const result = await sendPaymentChargeReceipt({
    attemptId,
    studioId,
    practitionerId,
  });
  revalidatePath(`/calendar/${appointmentId}`);
  if (!result.ok) return { ok: false, error: result.message };
  return { ok: true };
}

export async function refundFeeAttemptAction(
  formData: FormData,
): Promise<FeeReceiptActionResult> {
  let practitionerId: string, studioId: string;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (practitioner.role !== "owner") {
      logInternal("payment_refund_denied_not_owner", {
        studioId: studio.id,
        practitionerId: practitioner.id,
      });
      return { ok: false, error: OWNER_ONLY_REFUND_ERROR };
    }
    practitionerId = practitioner.id;
    studioId = studio.id;
  } catch {
    return { ok: false, error: NOT_AUTHORIZED_ERROR };
  }
  const attemptId = strOrEmpty(formData.get("attempt_id"));
  const appointmentId = strOrEmpty(formData.get("appointment_id"));
  if (!attemptId || !appointmentId) {
    return { ok: false, error: GENERIC_PRACTITIONER_ERROR };
  }
  {
    const { data: refundRow } = await createAdminClient()
      .from("payment_charge_attempts")
      .select("currency")
      .eq("id", attemptId)
      .eq("studio_id", studioId)
      .maybeSingle();
    if (refundRow) {
      const verdict = checkDisplayedCurrency(
        (refundRow as { currency?: unknown }).currency,
        strOrEmpty(formData.get("expected_currency")),
      );
      if (verdict !== "ok") {
        return {
          ok: false,
          error: verdict === "unverified" ? FEE_CURRENCY_UNVERIFIED_ERROR : FEE_CURRENCY_CHANGED_ERROR,
        };
      }
    }
  }
  const result = await refundPaymentChargeAttempt({
    attemptId,
    studioId,
    practitionerId,
  });
  revalidatePath(`/calendar/${appointmentId}`);
  if (!result.ok) return { ok: false, error: result.message };
  return { ok: true };
}
