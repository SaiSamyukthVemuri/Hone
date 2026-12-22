import "server-only";
import { sessionAttemptDisplayStatus } from "@/lib/billing/prepared-charge-expiry-rule";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { getChargeReadyCardAuthorizationStatus } from "@/lib/consent/current-card-authorization";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { accountCountryBlockingReason, accountCountryVerdict, JURISDICTION_UNVERIFIED_REASON, parsePaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { NO_CARD_ON_FILE_REASON } from "./session-payment-types";
import type {
  SessionPaymentCardAuthorizationSummary,
  SessionPaymentCardSummary,
  SessionPaymentClientSummary,
  SessionPaymentEligibility,
  SessionPaymentExistingAttemptSummary,
  SessionPaymentSessionSummary,
  SessionPaymentAppointmentSummary,
} from "./session-payment-types";

type Args = {
  studioId: string;
  sessionId: string;
  allowActiveAttempt?: boolean;
};

export const ELIGIBILITY_READ_FAILED_REASON =
  "Payment eligibility could not be verified. Refresh and try again.";

function pushReadFailure(reasons: string[]) {
  if (!reasons.includes(ELIGIBILITY_READ_FAILED_REASON)) {
    reasons.push(ELIGIBILITY_READ_FAILED_REASON);
  }
}

export async function getSessionPaymentEligibility(
  args: Args,
): Promise<SessionPaymentEligibility> {
  const admin = createAdminClient();
  const reasons: string[] = [];

  const { data: sessionRow, error: sessionErr } = await admin
    .from("sessions")
    .select(
      "id, studio_id, client_id, modality, started_at, ended_at, price_paid_cents, appointment_id, appointments(id, status, starts_at)",
    )
    .eq("id", args.sessionId)
    .eq("studio_id", args.studioId)
    .maybeSingle();

  let sessionSummary: SessionPaymentSessionSummary | null = null;
  let appointmentSummary: SessionPaymentAppointmentSummary | null = null;
  let clientId: string | null = null;

  if (sessionErr) {
    pushReadFailure(reasons);
  } else if (!sessionRow) {
    reasons.push("Session not found in this studio.");
  } else {
    sessionSummary = {
      id: sessionRow.id as string,
      modality: sessionRow.modality as string,
      startedAt: (sessionRow.started_at as string | null) ?? null,
      endedAt: (sessionRow.ended_at as string | null) ?? null,
      pricePaidCents:
        (sessionRow.price_paid_cents as number | null) ?? null,
    };
    clientId = sessionRow.client_id as string;
    const apptEmbed = (sessionRow as { appointments: unknown }).appointments;
    const apptObj =
      Array.isArray(apptEmbed)
        ? (apptEmbed[0] as Record<string, unknown> | undefined)
        : (apptEmbed as Record<string, unknown> | null);
    appointmentSummary = {
      id: (apptObj?.id as string | undefined) ?? (sessionRow.appointment_id as string | null) ?? null,
      status: (apptObj?.status as string | undefined) ?? null,
      startsAt: (apptObj?.starts_at as string | undefined) ?? null,
    };

    if (sessionSummary.startedAt == null) {
      reasons.push(
        "Session has not started yet. A session payment cannot be prepared until the session is in progress.",
      );
    }
    if (!appointmentSummary.id) {
      reasons.push(
        "Session is not linked to a confirmed appointment. Freeform-session payments are not supported in v1.",
      );
    } else if (appointmentSummary.status !== "completed") {
      reasons.push(
        `Appointment is not completed (current status: ${appointmentSummary.status ?? "unknown"}). Mark the appointment complete before preparing a session payment.`,
      );
    }
  }

  let cardSummary: SessionPaymentCardSummary | null = null;
  let cardPaymentMethodId: string | null = null;
  let stripeAccountIdFromCard: string | null = null;
  let stripeCustomerIdFromCard: string | null = null;
  let stripePaymentMethodIdFromCard: string | null = null;
  const livemode = inferStripeLivemode();
  if (clientId) {
    const { data: cardRow, error: cardErr } = await admin
      .from("client_payment_methods")
      .select(
        "id, brand, last4, exp_month, exp_year, status, stripe_livemode, stripe_account_id, stripe_customer_id, stripe_payment_method_id, card_authorization_signature_id",
      )
      .eq("studio_id", args.studioId)
      .eq("client_id", clientId)
      .eq("status", "active")
      .eq("stripe_livemode", livemode)
      .maybeSingle();
    if (cardErr) {
      pushReadFailure(reasons);
    } else if (!cardRow) {
      reasons.push(NO_CARD_ON_FILE_REASON);
    } else {
      cardSummary = {
        id: cardRow.id as string,
        brand: cardRow.brand as string,
        last4: cardRow.last4 as string,
        expMonth: cardRow.exp_month as number,
        expYear: cardRow.exp_year as number,
      };
      cardPaymentMethodId = cardRow.id as string;
      stripeAccountIdFromCard = (cardRow.stripe_account_id as string | null) ?? null;
      stripeCustomerIdFromCard = (cardRow.stripe_customer_id as string | null) ?? null;
      stripePaymentMethodIdFromCard = (cardRow.stripe_payment_method_id as string | null) ?? null;
    }
  }

  let cardAuthSummary: SessionPaymentCardAuthorizationSummary | null = null;
  if (clientId) {
    const status = await getChargeReadyCardAuthorizationStatus({
      studioId: args.studioId,
      clientId,
    });
    switch (status.kind) {
      case "authorization_unverified":
        // Constraint: a failed card-authorization read means authority is unknown; refuse.
        reasons.push(
          "Card authorization could not be verified. Refresh and try again.",
        );
        break;
      case "no_live_template":
        reasons.push(
          "Card authorization template is not configured. Set it up in Settings before preparing a session payment.",
        );
        break;
      case "unsigned":
        reasons.push(
          "Card authorization is not signed. Ask the client to open their portal and sign card authorization before a session payment can be prepared.",
        );
        break;
      case "signed_out_of_date":
        reasons.push(
          "Card authorization on file is out of date. Ask the client to open their portal and sign the updated card authorization before a session payment can be prepared.",
        );
        break;
      case "signed_current_but_card_pointer_stale":
        reasons.push(
          "Client must re-sign the current card authorization for the card on file.",
        );
        break;
      case "signed_current":
        cardAuthSummary = {
          signatureId: status.signatureId,
          templateVersion: status.templateVersion,
          signedAt: status.signedAt,
        };
        break;
    }
  }

  let resolvedStripeAccountId: string | null = stripeAccountIdFromCard;

  const jurisdictionRead = await getStudioPaymentJurisdiction(args.studioId);
  const jurisdiction = jurisdictionRead.ok ? jurisdictionRead.jurisdiction : null;
  if (!jurisdiction) reasons.push(JURISDICTION_UNVERIFIED_REASON);

  const { data: settings, error: settingsErr } = await admin
    .from("studio_payment_settings")
    .select(
      "stripe_account_id, stripe_account_status, stripe_livemode, stripe_account_country, stripe_account_country_conflict",
    )
    .eq("studio_id", args.studioId)
    .eq("stripe_livemode", livemode)
    .maybeSingle();
  if (settingsErr) {
    pushReadFailure(reasons);
  } else if (!settings) {
    reasons.push(
      "Studio payment settings are not configured. Complete Stripe onboarding in Settings before preparing a session payment.",
    );
  } else {
    if (!settings.stripe_account_id) {
      reasons.push(
        "Studio is missing a Stripe connected account. Complete Stripe onboarding in Settings.",
      );
    }
    if (settings.stripe_account_status !== "enabled") {
      const statusLabel =
        settings.stripe_account_status === "pending"
          ? "Stripe is still reviewing the studio's information"
          : settings.stripe_account_status === "restricted"
            ? "Stripe needs more information from the studio"
            : settings.stripe_account_status === "rejected"
              ? "Stripe declined the studio's account"
              : "The studio's Stripe account is not enabled yet";
      reasons.push(
        `${statusLabel}. Complete Stripe onboarding before preparing a session payment.`,
      );
    }
    if (settings.stripe_livemode !== livemode) {
      reasons.push(
        "Studio payment settings mode does not match the deployment mode.",
      );
    }
    if (jurisdiction && settings.stripe_account_id) {
      const countryReason = accountCountryBlockingReason(accountCountryVerdict(
        jurisdiction.country,
        (settings.stripe_account_country as string | null) ?? null,
        (settings.stripe_account_country_conflict as string | null) ?? null,
      ));
      if (countryReason) reasons.push(countryReason);
    }
    resolvedStripeAccountId =
      stripeAccountIdFromCard ?? (settings.stripe_account_id as string | null);
  }

  let existingAttempts: SessionPaymentExistingAttemptSummary[] = [];
  if (sessionSummary) {
    const { data: attemptRows, error: attemptsErr } = await admin
      .from("payment_charge_attempts")
      .select(
        "id, status, amount_cents, currency, created_at, stripe_payment_intent_id, stripe_charge_id, charged_at, failed_at, failure_code, failure_message_safe, receipt_status, receipt_sent_at, receipt_email_to, receipt_failure_code, receipt_failure_message_safe, refund_status, stripe_refund_status, refund_amount_cents, refunded_at, stripe_refund_id, stripe_charge_refund_event_id, refund_failure_code, refund_failure_message_safe, tax_cents, cancelled_reason",
      )
      .eq("studio_id", args.studioId)
      .eq("session_id", sessionSummary.id)
      .eq("charge_reason", "session_payment")
      .eq("stripe_livemode", livemode)
      .order("created_at", { ascending: false });
    // Constraint: a failed history read must not become empty history; that would allow a duplicate attempt.
    if (attemptsErr) {
      pushReadFailure(reasons);
    }
    existingAttempts = (attemptRows ?? []).map((row) => ({
      id: row.id as string,
      status: sessionAttemptDisplayStatus({ status: row.status as string, created_at: (row.created_at as string | null) ?? null, cancelled_reason: (row.cancelled_reason as string | null) ?? null }),
      amountCents: row.amount_cents as number,
      taxCents: row.tax_cents ?? null,
      currency: parsePaymentCurrency(row.currency),
      createdAt: row.created_at as string,
      stripePaymentIntentId:
        (row.stripe_payment_intent_id as string | null) ?? null,
      stripeChargeId: (row.stripe_charge_id as string | null) ?? null,
      chargedAt: (row.charged_at as string | null) ?? null,
      failedAt: (row.failed_at as string | null) ?? null,
      failureCode: (row.failure_code as string | null) ?? null,
      failureMessageSafe:
        (row.failure_message_safe as string | null) ?? null,
      receiptStatus: (row.receipt_status as string | null) ?? null,
      receiptSentAt: (row.receipt_sent_at as string | null) ?? null,
      receiptEmailTo: (row.receipt_email_to as string | null) ?? null,
      receiptFailureCode:
        (row.receipt_failure_code as string | null) ?? null,
      receiptFailureMessageSafe:
        (row.receipt_failure_message_safe as string | null) ?? null,
      refundStatus: (row.refund_status as string | null) ?? null,
      stripeRefundStatus: (row.stripe_refund_status as string | null) ?? null,
      refundAmountCents:
        (row.refund_amount_cents as number | null) ?? null,
      refundedAt: (row.refunded_at as string | null) ?? null,
      stripeRefundId: (row.stripe_refund_id as string | null) ?? null,
      cumulativeFullRefundVerified:
        typeof row.stripe_charge_refund_event_id === "string" && row.stripe_charge_refund_event_id.length > 0,
      refundFailureCode:
        (row.refund_failure_code as string | null) ?? null,
      refundFailureMessageSafe:
        (row.refund_failure_message_safe as string | null) ?? null,
    }));
    const blockingStatuses = new Set([
      "ready",
      "pending_stripe",
      "succeeded",
    ]);
    const activeAttempt = existingAttempts.find((a) =>
      blockingStatuses.has(a.status),
    );
    if (activeAttempt && !args.allowActiveAttempt) {
      reasons.push(
        `A session payment attempt is already prepared for this session (status: ${activeAttempt.status}). Cancel it before preparing another.`,
      );
    }
  }

  const client: SessionPaymentClientSummary | null = clientId
    ? { id: clientId, name: "" }
    : null;

  if (
    reasons.length === 0 &&
    sessionSummary &&
    client &&
    cardSummary &&
    cardAuthSummary &&
    cardPaymentMethodId &&
    resolvedStripeAccountId &&
    stripeCustomerIdFromCard &&
    stripePaymentMethodIdFromCard &&
    jurisdiction
  ) {
    return {
      eligible: true,
      session: sessionSummary,
      appointment: appointmentSummary ?? {
        id: null,
        status: null,
        startsAt: null,
      },
      client,
      card: cardSummary,
      cardAuthorization: cardAuthSummary,
      stripeAccountId: resolvedStripeAccountId,
      stripeCustomerId: stripeCustomerIdFromCard,
      stripePaymentMethodId: stripePaymentMethodIdFromCard,
      existingAttempts,
      jurisdiction,
    };
  }

  return {
    eligible: false,
    jurisdiction,
    blockingReasons: reasons.length > 0 ? reasons : [
      "Session payment cannot be prepared right now. Refresh and try again.",
    ],
    session: sessionSummary,
    appointment: appointmentSummary,
    client,
    card: cardSummary,
    cardAuthorization: cardAuthSummary,
    existingAttempts,
  };
}
