"use server";

import { expireStalePreparedCharges } from "@/lib/billing/prepared-charge-expiry";
import { CARD_GUARD_UNAVAILABLE_ERROR, CARD_MONEY_ELSEWHERE_ERROR, checkAppointmentCardMoney } from "@/lib/billing/appointment-card-guard";
import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { captureServerEvent } from "@/lib/analytics/server";
import {
  getAuthoritativeSessionPaymentAmount,
  loadFailureMessage,
} from "@/lib/billing/authoritative-session-payment";
import { unresolvedAmountMessage } from "@/lib/billing/session-payment-amount";
import { parsePaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { decideExecutionPricingPermission } from "@/lib/billing/execution-pricing-permission";
import {
  getSessionPaymentEligibility,
} from "@/lib/billing/session-payment-eligibility";
import {
  SESSION_PAYMENT_AMOUNT_CEILING_CENTS,
  SESSION_PAYMENT_INTERNAL_NOTE_MAX_LENGTH,
} from "@/lib/billing/session-payment-types";
import {
  decideCheckoutFinalAmount,
  OWNER_ONLY_AMOUNT_ERROR,
} from "@/lib/billing/checkout-final-amount";
import { getAppointmentSettlements } from "@/lib/billing/appointment-settlement";
import { insuredChargeRefusal, preparedChargeRefusal } from "@/lib/insurance/prepared-charge";
import { visitCopay } from "@/lib/insurance/visit-copay";
import { INSURANCE_UNREADABLE_ERROR } from "@/lib/insurance/visit-insurance";
import {
  runSessionPaymentCharge,
  type SessionPaymentChargeResult,
} from "@/lib/billing/session-payment-charge";
import {
  sendPaymentChargeReceipt,
  type SendPaymentChargeReceiptResult,
} from "@/lib/billing/payment-receipt";
import {
  autoSendReceiptAfterCharge,
  type AutoReceiptOutcome,
} from "@/lib/billing/auto-payment-receipt";
import {
  refundPaymentChargeAttempt,
  type PaymentRefundResult,
} from "@/lib/billing/payment-refund";
import { dbErrorCode, thrownErrorClass } from "@/lib/logging/error-class";
import { loadAppointmentSaleTax } from "@/lib/billing/tax/sale-tax-rate";
import { TAX_TIMEZONE_MISSING_MESSAGE, TAX_UNAVAILABLE_MESSAGE } from "@/lib/billing/tax/refusal-messages";

export type PrepareSessionPaymentResult =
  | { ok: true; attemptId: string }
  | {
      ok: false;
      error: string;
      blockingReasons?: string[];
      noChargeRequired?: true;
    };

const GENERIC_PRACTITIONER_ERROR =
  "We couldn't prepare this session payment. Please refresh and try again.";
const NOT_AUTHORIZED_ERROR =
  "You don't have permission to prepare a session payment in this studio.";
const SETTLED_EXTERNALLY_ERROR =
  "This appointment already has a recorded outcome (paid another way, or waived). The studio owner can correct that record if a card charge is the right thing.";

const OWNER_ONLY_REFUND_ERROR =
  "Only the studio owner can issue a refund.";
const NOTE_TOO_LONG_ERROR =
  `Internal note must be under ${SESSION_PAYMENT_INTERNAL_NOTE_MAX_LENGTH} characters.`;
const AUTHORITATIVE_AMOUNT_TOO_LARGE_ERROR =
  `This configured price is above the supported session-payment limit of $${(
    SESSION_PAYMENT_AMOUNT_CEILING_CENTS / 100
  ).toFixed(0)}. Review the pricing before preparing payment.`;
const CURRENCY_CHANGED_ERROR =
  "The currency shown for this charge no longer matches the studio's verified currency. Refresh the page, check the amount and currency, and try again.";
const CURRENCY_UNVERIFIED_ERROR =
  "The currency of this charge could not be verified, so it was not run. Refresh the page and try again.";
const DUPLICATE_ATTEMPT_ERROR =
  "A session payment attempt is already prepared for this session.";
const TAXED_TOTAL_TOO_LARGE_ERROR =
  "With tax added, this total is above the supported session-payment limit. Nothing was prepared.";
const TAXED_VISIT_BILLED_ERROR =
  "This visit has a bill, which already includes its tax. Take the card payment from the visit's bill. Nothing was prepared.";
const TAXED_EXCEEDS_OWED_ERROR =
  "This is more than the recorded balance before tax, and tax is added on top. Enter the balance before tax, or correct the recorded balance first. Nothing was prepared.";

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

function strOrEmpty(v: FormDataEntryValue | null): string {
  return typeof v === "string" ? v.trim() : "";
}

export async function prepareSessionPaymentChargeAction(
  formData: FormData,
): Promise<PrepareSessionPaymentResult> {
  let practitionerId: string;
  let studioId: string;
  let studioTimezone: string;
  let actorIsOwner: boolean;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (practitioner.role !== "owner") throw new Error("owner_only");
    practitionerId = practitioner.id;
    studioId = studio.id;
    studioTimezone = studio.timezone;
    actorIsOwner = practitioner.role === "owner";
  } catch (err) {
    logInternal("session_payment_prepare_auth_failed", { errorClass: thrownErrorClass(err) });
    return { ok: false, error: NOT_AUTHORIZED_ERROR };
  }

  const sessionId = strOrEmpty(formData.get("session_id"));
  const expectedRaw = strOrEmpty(formData.get("expected_amount_cents"));
  const finalAmountRaw = strOrEmpty(formData.get("final_amount_dollars"));
  const adjustmentReasonRaw = strOrEmpty(formData.get("adjustment_reason"));
  const internalNote = strOrEmpty(formData.get("internal_note"));

  if (!sessionId) {
    return { ok: false, error: GENERIC_PRACTITIONER_ERROR };
  }
  if (internalNote.length > SESSION_PAYMENT_INTERNAL_NOTE_MAX_LENGTH) {
    return { ok: false, error: NOTE_TOO_LONG_ERROR };
  }

  await expireStalePreparedCharges(createAdminClient(), { studioId, sessionId });
  const eligibility = await getSessionPaymentEligibility({
    studioId,
    sessionId,
  });
  if (!eligibility.eligible) {
    return {
      ok: false,
      error:
        "This session is not eligible for a session payment right now.",
      blockingReasons: eligibility.blockingReasons,
    };
  }

  if (
    parsePaymentCurrency(strOrEmpty(formData.get("expected_currency"))) !==
    eligibility.jurisdiction.currency
  ) {
    return { ok: false, error: CURRENCY_CHANGED_ERROR };
  }

  const clientId = eligibility.client.id;
  const appointmentId = eligibility.appointment.id ?? null;
  const insurance = appointmentId ? await visitCopay(studioId, appointmentId) : null;
  if (insurance === "unreadable") return { ok: false, error: INSURANCE_UNREADABLE_ERROR };
  let stillOwed = false;
  let recordedCents: number | null = null;

  if (appointmentId) {
    const settlements = await getAppointmentSettlements(studioId, [appointmentId], actorIsOwner);
    const live = settlements.ok
      ? settlements.byAppointmentId.get(appointmentId)
      : undefined;
    stillOwed = live?.method === "still_owes";
    recordedCents = live?.amountCents ?? null;
    if (live && live.method !== "still_owes") {
      return {
        ok: false,
        error: SETTLED_EXTERNALLY_ERROR,
      };
    }
    await expireStalePreparedCharges(createAdminClient(), { studioId, appointmentId, chargeReason: "session_payment" });
    const cardGuard = await checkAppointmentCardMoney({
      studioId, appointmentId, sessionId, livemode: inferStripeLivemode(), countPrepared: true,
    });
    if (cardGuard !== "clear") {
      return { ok: false, error: cardGuard === "unavailable" ? CARD_GUARD_UNAVAILABLE_ERROR : CARD_MONEY_ELSEWHERE_ERROR };
    }
  }

  const priced = await getAuthoritativeSessionPaymentAmount({
    studioId,
    sessionId,
    studioTimezone,
    viewerIsOwner: actorIsOwner,
  });
  if (!priced.ok) {
    return { ok: false, error: loadFailureMessage(priced.failure) };
  }
  if (priced.result.kind === "free") {
    return {
      ok: false,
      error: `${priced.result.serviceName} is free. No payment is required, so there is nothing to prepare.`,
    };
  }
  if (priced.result.kind !== "resolved") {
    return { ok: false, error: unresolvedAmountMessage(priced.result) };
  }
  const referenceCents = priced.result.amountCents;

  if (referenceCents > SESSION_PAYMENT_AMOUNT_CEILING_CENTS) {
    return { ok: false, error: AUTHORITATIVE_AMOUNT_TOO_LARGE_ERROR };
  }

  const decision = decideCheckoutFinalAmount({
    referenceCents,
    ceilingCents: SESSION_PAYMENT_AMOUNT_CEILING_CENTS,
    expectedReferenceRaw: expectedRaw,
    requestedFinalRaw: finalAmountRaw,
    adjustmentReasonRaw,
    internalNoteRaw: internalNote,
    actorIsOwner,
  });
  if (decision.kind === "no_charge_required") {
    return { ok: false, error: decision.message, noChargeRequired: true };
  }
  if (decision.kind === "reject") {
    if (decision.error === OWNER_ONLY_AMOUNT_ERROR) {
      logInternal("session_payment_amount_change_denied_not_owner", {
        studioId,
        practitionerId,
      });
    }
    return { ok: false, error: decision.error };
  }
  const insuredRefusal = !appointmentId ? null : await insuredChargeRefusal(studioId, appointmentId, insurance, { cents: decision.amountCents, owedCents: Math.min(referenceCents, recordedCents ?? referenceCents), stillOwed });
  if (insuredRefusal) return { ok: false, error: insuredRefusal };

  const admin = createAdminClient();
  const saleTax = await loadAppointmentSaleTax(admin, studioId, appointmentId);
  if (saleTax.kind === "refused") {
    return { ok: false, error: saleTax.message };
  }
  if (saleTax.kind === "taxed") {
    const { data: taxedRows, error: taxedErr } = await admin.rpc("create_taxed_session_charge_attempt", {
      p_studio_id: studioId,
      p_client_id: clientId,
      p_appointment_id: appointmentId,
      p_session_id: sessionId,
      p_practitioner_id: practitionerId,
      p_subtotal_cents: decision.amountCents,
      p_currency: eligibility.jurisdiction.currency,
      p_client_payment_method_id: eligibility.card.id,
      p_card_authorization_signature_id: eligibility.cardAuthorization.signatureId,
      p_stripe_account_id: eligibility.stripeAccountId,
      p_stripe_customer_id: eligibility.stripeCustomerId,
      p_stripe_payment_method_id: eligibility.stripePaymentMethodId,
      p_stripe_livemode: inferStripeLivemode(),
      p_internal_note: decision.internalNote,
    });
    if (taxedErr) {
      if ((taxedErr as { code?: string }).code === "23505") {
        return { ok: false, error: DUPLICATE_ATTEMPT_ERROR };
      }
      logInternal("session_payment_prepare_taxed_failed", { code: dbErrorCode(taxedErr), sessionId });
      return { ok: false, error: TAX_UNAVAILABLE_MESSAGE };
    }
    const taxed = (Array.isArray(taxedRows) ? taxedRows[0] : taxedRows) as
      | { result?: string; attempt_id?: string | null }
      | null
      | undefined;
    if (taxed?.result === "created" && taxed.attempt_id) {
      revalidatePath(`/clients/${clientId}/sessions/${sessionId}`);
      return { ok: true, attemptId: taxed.attempt_id };
    }
    if (taxed?.result === "tax_timezone_missing") return { ok: false, error: TAX_TIMEZONE_MISSING_MESSAGE };
    if (taxed?.result === "amount_too_large") return { ok: false, error: TAXED_TOTAL_TOO_LARGE_ERROR };
    if (taxed?.result === "visit_billed") return { ok: false, error: TAXED_VISIT_BILLED_ERROR };
    if (taxed?.result === "exceeds_owed_balance") return { ok: false, error: TAXED_EXCEEDS_OWED_ERROR };
    return { ok: false, error: TAX_UNAVAILABLE_MESSAGE };
  }
  const { data: inserted, error: insertErr } = await admin
    .from("payment_charge_attempts")
    .insert({
      studio_id: studioId,
      charge_reason: "session_payment",
      client_id: clientId,
      appointment_id: appointmentId,
      session_id: sessionId,
      created_by_practitioner_id: practitionerId,
      amount_cents: decision.amountCents,
      currency: eligibility.jurisdiction.currency,
      status: "ready",
      client_payment_method_id: eligibility.card.id,
      card_authorization_signature_id:
        eligibility.cardAuthorization.signatureId,
      stripe_account_id: eligibility.stripeAccountId,
      stripe_customer_id: eligibility.stripeCustomerId,
      stripe_payment_method_id: eligibility.stripePaymentMethodId,
      stripe_livemode: inferStripeLivemode(),
      internal_note: decision.internalNote,
    })
    .select("id")
    .single();

  if (insertErr) {
    if (insertErr.code === "23505") {
      return { ok: false, error: DUPLICATE_ATTEMPT_ERROR };
    }
    logInternal("session_payment_prepare_insert_failed", {
      code: dbErrorCode(insertErr),
      sessionId,
    });
    return { ok: false, error: GENERIC_PRACTITIONER_ERROR };
  }

  revalidatePath(`/clients/${clientId}/sessions/${sessionId}`);

  return { ok: true, attemptId: inserted.id };
}

export type CancelReadySessionPaymentResult =
  | { ok: true; previousAmountCents: number }
  | { ok: false; error: string };

const CHANGE_AMOUNT_CANCEL_REASON =
  "Cancelled before charging so the owner could change the amount.";
const CHANGE_AMOUNT_ALREADY_CANCELLED_ERROR =
  "This prepared payment was already cancelled, so nothing was charged. Refresh to prepare it again.";
const CHANGE_AMOUNT_CHARGE_STARTED_ERROR =
  "This payment's charge has already started, so its amount can no longer be changed. Refresh to see its current state.";
const CHANGE_AMOUNT_UNAVAILABLE_ERROR =
  "This prepared payment can no longer be changed here. Refresh to see its current state.";

// Constraint: only ready -> cancelled, like the settlement retire and fee cancel; never a money column.
export async function cancelReadySessionPaymentAction(
  formData: FormData,
): Promise<CancelReadySessionPaymentResult> {
  let practitionerId: string;
  let studioId: string;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (practitioner.role !== "owner") {
      logInternal("session_payment_amount_change_denied_not_owner", {
        studioId: studio.id,
        practitionerId: practitioner.id,
      });
      return { ok: false, error: OWNER_ONLY_AMOUNT_ERROR };
    }
    practitionerId = practitioner.id;
    studioId = studio.id;
  } catch (err) {
    logInternal("session_payment_cancel_ready_auth_failed", { errorClass: thrownErrorClass(err) });
    return { ok: false, error: NOT_AUTHORIZED_ERROR };
  }

  const attemptId = strOrEmpty(formData.get("attempt_id"));
  const clientId = strOrEmpty(formData.get("client_id"));
  const sessionId = strOrEmpty(formData.get("session_id"));
  if (!attemptId) {
    return { ok: false, error: GENERIC_PRACTITIONER_ERROR };
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("payment_charge_attempts")
    .update({
      status: "cancelled",
      cancelled_at: new Date().toISOString(),
      cancelled_by_practitioner_id: practitionerId,
      cancelled_reason: CHANGE_AMOUNT_CANCEL_REASON,
    })
    .eq("id", attemptId)
    .eq("studio_id", studioId)
    .eq("charge_reason", "session_payment")
    .eq("status", "ready")
    .is("stripe_payment_intent_id", null)
    .is("charged_at", null)
    .is("visit_bill_id", null)
    .select("id, amount_cents, subtotal_cents")
    .maybeSingle();
  if (error) {
    logInternal("session_payment_cancel_ready_update_failed", {
      code: dbErrorCode(error),
      attemptId,
    });
    return { ok: false, error: GENERIC_PRACTITIONER_ERROR };
  }
  if (!data) {
    const { data: current, error: currentErr } = await admin
      .from("payment_charge_attempts")
      .select("status, stripe_payment_intent_id, charged_at")
      .eq("id", attemptId)
      .eq("studio_id", studioId)
      .maybeSingle();
    if (currentErr) return { ok: false, error: CHANGE_AMOUNT_UNAVAILABLE_ERROR };
    const row = current as { status?: string; stripe_payment_intent_id?: string | null; charged_at?: string | null } | null;
    if (row && (row.stripe_payment_intent_id || row.charged_at || row.status === "pending_stripe" || row.status === "succeeded")) {
      return { ok: false, error: CHANGE_AMOUNT_CHARGE_STARTED_ERROR };
    }
    if (row?.status === "cancelled") return { ok: false, error: CHANGE_AMOUNT_ALREADY_CANCELLED_ERROR };
    return { ok: false, error: CHANGE_AMOUNT_UNAVAILABLE_ERROR };
  }

  if (clientId && sessionId) {
    revalidatePath(`/clients/${clientId}/sessions/${sessionId}`);
  } else {
    revalidatePath("/clients");
  }
  return {
    ok: true,
    previousAmountCents:
      (data as { amount_cents: number; subtotal_cents: number | null }).subtotal_cents ??
      (data as { amount_cents: number }).amount_cents,
  };
}

export type ExecuteSessionPaymentResult =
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
        | "authorization_not_current"
        | "not_found"
        | "not_authorized";
      error: string;
      blockingReasons?: string[];
      failureCode?: string | null;
    };

export async function executeSessionPaymentChargeAction(
  formData: FormData,
): Promise<ExecuteSessionPaymentResult> {
  let practitionerId: string;
  let studioId: string;
  let studioTimezone: string;
  let viewerIsOwner: boolean;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (practitioner.role !== "owner") throw new Error("owner_only");
    practitionerId = practitioner.id;
    studioId = studio.id;
    studioTimezone = studio.timezone;
    viewerIsOwner = practitioner.role === "owner";
  } catch (err) {
    logInternal("session_payment_execute_auth_failed", { errorClass: thrownErrorClass(err) });
    return {
      ok: false,
      outcome: "not_authorized",
      error: NOT_AUTHORIZED_ERROR,
    };
  }

  const attemptId = strOrEmpty(formData.get("attempt_id"));
  const confirmCharge = strOrEmpty(formData.get("confirm_charge"));
  const clientId = strOrEmpty(formData.get("client_id"));
  const sessionId = strOrEmpty(formData.get("session_id"));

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
      error: inferStripeLivemode()
        ? "Confirm the charge before running it."
        : "Confirm the test charge before running it.",
    };
  }

  {
    const admin = createAdminClient();
    const { data: attemptRow, error: attemptRowError } = await admin
      .from("payment_charge_attempts")
      .select("session_id, currency")
      .eq("id", attemptId)
      .eq("studio_id", studioId)
      .maybeSingle();
    const attemptSessionId = (attemptRow as { session_id?: string | null } | null)
      ?.session_id;
    if (attemptRow) {
      const persisted = parsePaymentCurrency(
        (attemptRow as { currency?: unknown }).currency,
      );
      if (persisted === null) {
        return { ok: false, outcome: "blocked", error: CURRENCY_UNVERIFIED_ERROR };
      }
      if (
        parsePaymentCurrency(strOrEmpty(formData.get("expected_currency"))) !==
        persisted
      ) {
        return { ok: false, outcome: "blocked", error: CURRENCY_CHANGED_ERROR };
      }
    }
    const priced = attemptRowError || !attemptSessionId
      ? null
      : await getAuthoritativeSessionPaymentAmount({
          studioId,
          sessionId: attemptSessionId,
          studioTimezone,
          viewerIsOwner,
        });
    const permission = decideExecutionPricingPermission(priced);
    if (!permission.allow) {
      return { ok: false, outcome: "blocked", error: permission.error };
    }
    const insuredRefusal = await preparedChargeRefusal(studioId, attemptId, priced, viewerIsOwner);
    if (insuredRefusal) return { ok: false, outcome: "blocked", error: insuredRefusal };
  }

  const result: SessionPaymentChargeResult = await runSessionPaymentCharge({
    attemptId,
    studioId,
    practitionerId,
  });

  if (clientId && sessionId) {
    revalidatePath(`/clients/${clientId}/sessions/${sessionId}`);
  } else {
    revalidatePath("/clients");
  }

  if (result.ok) {
    captureServerEvent({
      actor: { kind: "user", id: practitionerId },
      event: "payment_charge_executed",
      properties: { studio_id: studioId },
    });

    const receipt = await autoSendReceiptAfterCharge({
      charge: result,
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
    outcome: result.outcome,
    error: result.message,
    blockingReasons: result.blockingReasons,
    failureCode: result.failureCode ?? null,
  };
}

export type SendPaymentReceiptActionResult =
  | { ok: true; outcome: "sent"; emailTo: string }
  | {
      ok: false;
      outcome:
        | "not_found"
        | "not_succeeded"
        | "missing_payment_intent"
        | "already_sent"
        | "in_flight"
        | "client_email_missing"
        | "studio_missing"
        | "send_failed_retryable"
        | "send_failed_terminal"
        | "receipt_pdf_unavailable"
        | "blocked_by_refund"
        | "send_failed_state_not_recorded"
        | "send_ambiguous_state_not_recorded"
        | "sent_but_record_update_failed"
        | "not_authorized"
        | "database_error";
      error: string;
      emailTo?: string;
      sentAt?: string | null;
    };

export async function sendPaymentChargeReceiptAction(
  formData: FormData,
): Promise<SendPaymentReceiptActionResult> {
  let practitionerId: string;
  let studioId: string;
  let studioTimezone: string;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (practitioner.role !== "owner") throw new Error("owner_only");
    practitionerId = practitioner.id;
    studioId = studio.id;
    studioTimezone = studio.timezone;
  } catch (err) {
    logInternal("payment_receipt_action_auth_failed", { errorClass: thrownErrorClass(err) });
    return {
      ok: false,
      outcome: "not_authorized",
      error: NOT_AUTHORIZED_ERROR,
    };
  }

  const attemptId = strOrEmpty(formData.get("attempt_id"));
  const clientId = strOrEmpty(formData.get("client_id"));
  const sessionId = strOrEmpty(formData.get("session_id"));
  if (!attemptId) {
    return {
      ok: false,
      outcome: "not_found",
      error: GENERIC_PRACTITIONER_ERROR,
    };
  }

  const result: SendPaymentChargeReceiptResult =
    await sendPaymentChargeReceipt({
      attemptId,
      studioId,
      practitionerId,
    });

  if (clientId && sessionId) {
    revalidatePath(`/clients/${clientId}/sessions/${sessionId}`);
  } else {
    revalidatePath("/clients");
  }

  if (result.ok) {
    return { ok: true, outcome: "sent", emailTo: result.emailTo };
  }
  return {
    ok: false,
    outcome: result.reason,
    error: result.message,
    emailTo: result.emailTo,
    sentAt: result.sentAt,
  };
}

const BILLED_REFUND_ERROR =
  "This visit is paid through the visit bill. Refund a payment from Payments for this visit (open Quick checkout from the calendar or dashboard).";

export type RefundPaymentActionResult =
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
        | "visit_billed"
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
      error: string;
      failureCode?: string | null;
    };

export async function refundPaymentChargeAttemptAction(
  formData: FormData,
): Promise<RefundPaymentActionResult> {
  let practitionerId: string;
  let studioId: string;
  let studioTimezone: string;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (practitioner.role !== "owner") {
      logInternal("payment_refund_denied_not_owner", {
        studioId: studio.id,
        practitionerId: practitioner.id,
      });
      return {
        ok: false,
        outcome: "not_authorized",
        error: OWNER_ONLY_REFUND_ERROR,
      };
    }
    practitionerId = practitioner.id;
    studioId = studio.id;
    studioTimezone = studio.timezone;
  } catch (err) {
    logInternal("payment_refund_action_auth_failed", { errorClass: thrownErrorClass(err) });
    return {
      ok: false,
      outcome: "not_authorized",
      error: NOT_AUTHORIZED_ERROR,
    };
  }

  const attemptId = strOrEmpty(formData.get("attempt_id"));
  const clientId = strOrEmpty(formData.get("client_id"));
  const sessionId = strOrEmpty(formData.get("session_id"));
  const internalNoteRaw = strOrEmpty(formData.get("internal_note"));
  const internalNote =
    internalNoteRaw.length > 0 ? internalNoteRaw : null;

  if (!attemptId) {
    return {
      ok: false,
      outcome: "not_found",
      error: GENERIC_PRACTITIONER_ERROR,
    };
  }

  {
    const { data: refundRow, error: refundReadErr } = await createAdminClient()
      .from("payment_charge_attempts")
      .select("currency, visit_bill_id")
      .eq("id", attemptId)
      .eq("studio_id", studioId)
      .maybeSingle();
    if (refundReadErr) {
      return { ok: false, outcome: "amount_invalid", error: CURRENCY_UNVERIFIED_ERROR };
    }
    if (refundRow && (refundRow as { visit_bill_id?: unknown }).visit_bill_id) {
      return { ok: false, outcome: "visit_billed", error: BILLED_REFUND_ERROR };
    }
    if (refundRow) {
      const persisted = parsePaymentCurrency(
        (refundRow as { currency?: unknown }).currency,
      );
      if (persisted === null) {
        return { ok: false, outcome: "amount_invalid", error: CURRENCY_UNVERIFIED_ERROR };
      }
      if (
        parsePaymentCurrency(strOrEmpty(formData.get("expected_currency"))) !==
        persisted
      ) {
        return { ok: false, outcome: "amount_invalid", error: CURRENCY_CHANGED_ERROR };
      }
    }
  }

  const result: PaymentRefundResult = await refundPaymentChargeAttempt({
    attemptId,
    studioId,
    practitionerId,
    internalNote,
  });

  if (clientId && sessionId) {
    revalidatePath(`/clients/${clientId}/sessions/${sessionId}`);
  } else {
    revalidatePath("/clients");
  }

  if (result.ok) {
    captureServerEvent({
      actor: { kind: "user", id: practitionerId },
      event: "payment_refunded",
      properties: { studio_id: studioId },
    });
    return {
      ok: true,
      outcome: "succeeded",
      stripeRefundId: result.stripeRefundId,
      refundedAt: result.refundedAt,
      refundAmountCents: result.refundAmountCents,
    };
  }
  return {
    ok: false,
    outcome: result.outcome,
    error: result.message,
    failureCode: result.failureCode ?? null,
  };
}
