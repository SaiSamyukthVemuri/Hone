import "server-only";
import { clientDisplayName } from "@/lib/clients/identity";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { JURISDICTION_UNVERIFIED_REASON } from "@/lib/billing/payment-jurisdiction";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { feePrepareBlock } from "@/lib/billing/manual-fee-one-per-appointment";
import { liveChargeReasonBlockMessage } from "@/lib/billing/live-charge-reason-allowlist";
import { loadCancellationFeeRules } from "@/lib/billing/cancellation-fee-rules-server";
import { selectCancellationFeeTier } from "@/lib/billing/cancellation-fee-rules";
import { manualFeeSettingBlockMessage } from "@/lib/billing/manual-fee-studio-setting";
import {
  type EligibilityAppointmentSummary,
  type EligibilityCardAuthorizationSummary,
  type EligibilityCardSummary,
  type EligibilityClientSummary,
  type EligibilityExistingAttemptSummary,
  type EligibilityPolicyAckSummary,
  type ManualFeeBasis,
  type ManualFeeChargeType,
  type ManualFeeEligibility,
} from "./manual-fee-types";
import { loadAppointmentSessionPrice } from "@/lib/billing/authoritative-appointment-price";
import { computePercentFee, fixedFeeCentsIssue, isValidPercentBp, noFeeOwedMessage, percentFeeRefusalMessage } from "@/lib/billing/manual-fee-percent";
export {
  MANUAL_FEE_AMOUNT_CEILING_CENTS,
  MANUAL_FEE_INTERNAL_NOTE_MAX_LENGTH,
  type ManualFeeChargeType,
  type ManualFeeEligibility,
} from "./manual-fee-types";

type Args = {
  studioId: string;
  appointmentId: string;
  chargeType: ManualFeeChargeType;
};

export const ELIGIBILITY_READ_FAILED_REASON =
  "Payment eligibility could not be verified. Refresh and try again.";

function pushReadFailure(reasons: string[]) {
  if (!reasons.includes(ELIGIBILITY_READ_FAILED_REASON)) {
    reasons.push(ELIGIBILITY_READ_FAILED_REASON);
  }
}

export async function getManualFeeChargeEligibility(
  args: Args,
): Promise<ManualFeeEligibility> {
  const admin = createAdminClient();
  const reasons: string[] = [];

  const { data: apptRow, error: apptErr } = await admin
    .from("appointments")
    .select(
      "id, studio_id, client_id, status, starts_at, cancelled_at, created_at, service:services(name), client:clients(id, name, preferred_name)",
    )
    .eq("id", args.appointmentId)
    .eq("studio_id", args.studioId)
    .maybeSingle();
  type ApptJoin = {
    id: string;
    studio_id: string;
    client_id: string;
    status: string;
    starts_at: string;
    cancelled_at: string | null;
    created_at: string;
    service: { name: string } | { name: string }[] | null;
    client: { id: string; name: string; preferred_name: string | null } | { id: string; name: string; preferred_name: string | null }[] | null;
  };
  const appt = apptRow as ApptJoin | null;

  let appointmentSummary: EligibilityAppointmentSummary | null = null;
  let clientSummary: EligibilityClientSummary | null = null;
  let clientId: string | null = null;
  const serverChargeType: ManualFeeChargeType = args.chargeType;
  if (apptErr) {
    pushReadFailure(reasons);
  } else if (!appt) {
    reasons.push("Appointment not found for this studio.");
  } else {
    clientId = appt.client_id;
    const pick = <T>(v: T | T[] | null): T | null =>
      Array.isArray(v) ? (v[0] ?? null) : v;
    const service = pick(appt.service);
    const client = pick(appt.client);
    appointmentSummary = {
      id: appt.id,
      status:
        appt.status === "cancelled" || appt.status === "no_show"
          ? appt.status
          : "other",
      starts_at: appt.starts_at,
      cancelled_at: appt.cancelled_at,
      created_at: appt.created_at,
      service_name: service?.name ?? null,
    };
    clientSummary = client
      ? { id: client.id, name: clientDisplayName(client) }
      : null;
    const ALLOWED_STATUS_CHARGE_PAIRS: Record<
      string,
      ReadonlySet<ManualFeeChargeType>
    > = {
      cancelled: new Set(["late_cancel"]),
      no_show: new Set(["no_show"]),
    };
    if (!ALLOWED_STATUS_CHARGE_PAIRS[appt.status]?.has(serverChargeType)) {
      reasons.push(
        serverChargeType === "late_cancel"
          ? "Late cancellation fee requires a cancelled appointment."
          : "No-show fee requires a no-show appointment.",
      );
    }
  }

  let cardSummary: EligibilityCardSummary | null = null;
  let cardSignatureId: string | null = null;
  let cardPaymentMethodId: string | null = null;
  const livemode = inferStripeLivemode();
  const feeChargeReason =
    serverChargeType === "no_show" ? "no_show_fee" : "late_cancellation_fee";
  const liveHold = liveChargeReasonBlockMessage(feeChargeReason, livemode, args.studioId);
  if (liveHold) {
    reasons.push(liveHold);
  }
  if (clientId) {
    const { data: cardRow, error: cardErr } = await admin
      .from("client_payment_methods")
      .select(
        "id, brand, last4, exp_month, exp_year, status, stripe_livemode, card_authorization_signature_id",
      )
      .eq("studio_id", args.studioId)
      .eq("client_id", clientId)
      .eq("status", "active")
      .eq("stripe_livemode", livemode)
      .maybeSingle();
    if (cardErr) {
      pushReadFailure(reasons);
    } else if (!cardRow) {
      reasons.push(
        "No card on file. Ask the client to open their portal and add a card. They must first sign card authorization in the portal before the Add card option appears.",
      );
    } else {
      cardSummary = {
        id: cardRow.id,
        brand: cardRow.brand,
        last4: cardRow.last4,
        exp_month: cardRow.exp_month,
        exp_year: cardRow.exp_year,
      };
      cardPaymentMethodId = cardRow.id;
      if (!cardRow.card_authorization_signature_id) {
        reasons.push(
          "Card authorization not signed. The client must sign card authorization in the portal before a card can be added or a manual fee can be prepared.",
        );
      } else {
        cardSignatureId = cardRow.card_authorization_signature_id;
      }
    }
  }

  let cardAuthorizationSummary: EligibilityCardAuthorizationSummary | null =
    null;
  if (cardSignatureId && clientId) {
    const { data: sigRow, error: sigErr } = await admin
      .from("client_consent_signatures")
      .select(
        "id, signed_at, signature_name, template_title_snapshot, template_id, template_version, studio_id, client_id",
      )
      .eq("id", cardSignatureId)
      .eq("studio_id", args.studioId)
      .eq("client_id", clientId)
      .maybeSingle();
    if (sigErr) {
      pushReadFailure(reasons);
    } else if (!sigRow) {
      reasons.push(
        "Card authorization signature missing or not scoped to this client.",
      );
    } else {
      const { data: liveTemplate, error: liveTemplateErr } = await admin
        .from("consent_form_templates")
        .select("id, version")
        .eq("id", sigRow.template_id)
        .eq("studio_id", args.studioId)
        .eq("is_live", true)
        .eq("status", "active")
        .eq("form_type", "card_authorization")
        .maybeSingle();
      if (liveTemplateErr) {
        pushReadFailure(reasons);
      } else if (!liveTemplate) {
        reasons.push(
          "Card authorization template is no longer live. Ask the client to open their portal and sign the current card authorization.",
        );
      } else if (sigRow.template_version !== liveTemplate.version) {
        reasons.push(
          "Card authorization on file is out of date. Ask the client to open their portal and sign the updated card authorization.",
        );
      } else {
        cardAuthorizationSummary = {
          signature_id: sigRow.id,
          signed_at: sigRow.signed_at,
          signature_name: sigRow.signature_name,
          template_title_snapshot: sigRow.template_title_snapshot,
        };
      }
    }
  }

  let policyAckSummary: EligibilityPolicyAckSummary | null = null;
  let policyAckId: string | null = null;
  let policySnapshotHash: string | null = null;
  if (clientId) {
    const { data: ackRow, error: ackErr } = await admin
      .from("appointment_policy_acknowledgements")
      .select("id, acknowledged_at, policy_snapshot_hash")
      .eq("studio_id", args.studioId)
      .eq("appointment_id", args.appointmentId)
      .eq("client_id", clientId)
      .order("acknowledged_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (ackErr) {
      pushReadFailure(reasons);
    } else if (!ackRow) {
      reasons.push(
        "No policy acknowledgement found for this appointment.",
      );
    } else {
      policyAckSummary = {
        id: ackRow.id,
        acknowledged_at: ackRow.acknowledged_at,
        policy_snapshot_hash: ackRow.policy_snapshot_hash,
      };
      policyAckId = ackRow.id;
      policySnapshotHash = ackRow.policy_snapshot_hash;
    }
  }

  let amountCents: number | null = null;
  let feeBasis: ManualFeeBasis | null = null;
  let noFeeOwed = false;
  let currency: string | null = null;
  const { data: studioRow, error: studioErr } = await admin
    .from("studios")
    .select(
      "late_cancel_fee_cents, no_show_fee_cents, late_cancel_fee_enabled, no_show_fee_enabled, late_cancel_fee_mode, no_show_fee_mode, late_cancel_fee_percent_bp, no_show_fee_percent_bp, timezone",
    )
    .eq("id", args.studioId)
    .maybeSingle();
  if (studioErr) {
    pushReadFailure(reasons);
  } else if (!studioRow) {
    reasons.push("Studio not found.");
  } else {
    const cancellationConfig = serverChargeType === "late_cancel" ? await loadCancellationFeeRules(admin, args.studioId) : null;
    let cancellationRate: { mode: "fixed" | "percent"; value: number } | null = null;
    if (cancellationConfig) {
      if (!cancellationConfig.ok) reasons.push(cancellationConfig.error);
      else {
        if (policySnapshotHash !== cancellationConfig.policyHash) reasons.push("This appointment’s acknowledged policy differs from the policy reviewed for these fee rules. No fee can be prepared.");
        const selection = selectCancellationFeeTier({ rules: cancellationConfig.rules, startsAt: appointmentSummary?.starts_at ?? null, cancelledAt: appointmentSummary?.cancelled_at ?? null, timezone: cancellationConfig.timezone });
        if (!selection.ok) reasons.push(selection.error);
        else cancellationRate = selection.rate;
      }
    }
    const settingHold = serverChargeType === "late_cancel" ? null : manualFeeSettingBlockMessage(feeChargeReason, studioRow);
    if (settingHold) reasons.push(settingHold);
    const configuredMode =
      serverChargeType === "late_cancel" ? cancellationRate?.mode : studioRow.no_show_fee_mode;
    if (configuredMode === "percent") {
      const bp =
        serverChargeType === "late_cancel" ? cancellationRate?.value : studioRow.no_show_fee_percent_bp;
      if (!isValidPercentBp(bp)) {
        reasons.push(percentFeeRefusalMessage("invalid_percent"));
      } else if (clientId) {
        const price = await loadAppointmentSessionPrice({
          admin,
          studioId: args.studioId,
          appointmentId: args.appointmentId,
          studioTimezone: studioRow.timezone,
        });
        if (!price.ok) {
          if (price.reason === "read_failed") pushReadFailure(reasons);
          else reasons.push("Appointment not found for this studio.");
        } else if (price.result.kind === "free") {
          noFeeOwed = true;
          reasons.push(noFeeOwedMessage(0, bp));
        } else if (price.result.kind !== "resolved") {
          reasons.push(
            price.result.kind === "ambiguous_custom_pricing"
              ? "This client has conflicting current custom prices for this service, so a percentage fee cannot be calculated."
              : price.result.kind === "invalid_custom_pricing"
                ? "This client's recorded price for this service is not a usable price, so a percentage fee cannot be calculated."
              : price.result.kind === "missing_service"
                ? "This appointment has no booked service, so a percentage fee cannot be calculated."
                : "No price is configured for this appointment's service, so a percentage fee cannot be calculated.",
          );
        } else {
          const computed = computePercentFee(price.result.amountCents, bp);
          if (!computed.ok) {
            if (computed.reason === "no_fee_owed") {
              noFeeOwed = true;
              reasons.push(noFeeOwedMessage(computed.basisCents, computed.percentBp));
            } else {
              reasons.push(percentFeeRefusalMessage(computed.reason));
            }
          } else {
            amountCents = computed.amountCents;
            feeBasis = { calcMode: "percent", basisCents: computed.basisCents, percentBp: computed.percentBp };
          }
        }
      }
    } else if (configuredMode !== "fixed") {
      reasons.push("The fee mode for this studio could not be read.");
    } else {
      const cents =
        serverChargeType === "late_cancel"
          ? cancellationRate?.value
          : studioRow.no_show_fee_cents;
      // Constraint: a $0 fee must never become a ready attempt.
      const centsIssue = fixedFeeCentsIssue(cents);
      if (centsIssue === "not_configured") {
        reasons.push(
          serverChargeType === "late_cancel"
            ? "Late cancellation fee amount is not configured."
            : "No-show fee amount is not configured.",
        );
      } else if (centsIssue === "out_of_range" || typeof cents !== "number") {
        reasons.push("Configured fee amount is outside the allowed range.");
      } else {
        amountCents = cents;
        feeBasis = { calcMode: "fixed", basisCents: null, percentBp: null };
      }
    }
  }

  {
    const jurisdictionRead = await getStudioPaymentJurisdiction(args.studioId);
    if (!jurisdictionRead.ok) {
      reasons.push(JURISDICTION_UNVERIFIED_REASON);
    } else if (amountCents != null) {
      currency = jurisdictionRead.jurisdiction.currency;
    }
  }

  const [canonicalRes, legacyRes] = await Promise.all([
    admin
      .from("payment_charge_attempts")
      .select(
        "id, charge_reason, status, amount_cents, currency, calc_mode, basis_cents, percent_bp, created_at, stripe_payment_intent_id, stripe_charge_id, stripe_status, charged_at, failed_at, failure_code, failure_message_safe, cancelled_at, cancelled_reason, refund_status, refund_amount_cents, stripe_refund_status, stripe_refund_id, stripe_charge_refund_event_id, refunded_at, receipt_sent_at, updated_at",
      )
      .eq("studio_id", args.studioId)
      .eq("appointment_id", args.appointmentId)
      .in("charge_reason", ["no_show_fee", "late_cancellation_fee"])
      .eq("stripe_livemode", livemode)
      .order("created_at", { ascending: false }),
    admin
      .from("manual_fee_charge_attempts")
      .select(
        "id, charge_type, status, amount_cents, currency, created_at, stripe_payment_intent_id, stripe_charge_id, stripe_status, charged_at, failed_at, failure_code, failure_message, cancelled_at, cancelled_reason",
      )
      .eq("studio_id", args.studioId)
      .eq("appointment_id", args.appointmentId)
      .eq("stripe_livemode", livemode)
      .order("created_at", { ascending: false }),
  ]);
  const canonicalRows = canonicalRes.data;
  const legacyRows = legacyRes.data;
  if (canonicalRes.error || legacyRes.error) {
    pushReadFailure(reasons);
  }
  const reasonToType = (reason: string): ManualFeeChargeType =>
    reason === "no_show_fee" ? "no_show" : "late_cancel";
  const existingAttempts: EligibilityExistingAttemptSummary[] = [
    ...(canonicalRows ?? []).map((row) => ({
      id: row.id as string,
      charge_type: reasonToType(row.charge_reason as string),
      status: row.status as string,
      amount_cents: row.amount_cents as number,
      calc_mode: (row.calc_mode as "fixed" | "percent" | null) ?? null,
      basis_cents: (row.basis_cents as number | null) ?? null,
      percent_bp: (row.percent_bp as number | null) ?? null,
      currency: row.currency as string,
      created_at: row.created_at as string,
      stripe_payment_intent_id:
        (row.stripe_payment_intent_id as string | null) ?? null,
      stripe_charge_id: (row.stripe_charge_id as string | null) ?? null,
      stripe_status: (row.stripe_status as string | null) ?? null,
      charged_at: (row.charged_at as string | null) ?? null,
      failed_at: (row.failed_at as string | null) ?? null,
      failure_code: (row.failure_code as string | null) ?? null,
      failure_message: (row.failure_message_safe as string | null) ?? null,
      cancelled_at: (row.cancelled_at as string | null) ?? null,
      cancelled_reason: (row.cancelled_reason as string | null) ?? null,
      refund_status: (row.refund_status as string | null) ?? null,
      refund_amount_cents: (row.refund_amount_cents as number | null) ?? null,
      refunded_at: (row.refunded_at as string | null) ?? null,
      stripe_refund_status: (row.stripe_refund_status as string | null) ?? null,
      stripe_refund_id: (row.stripe_refund_id as string | null) ?? null,
      cumulative_full_refund_verified:
        typeof row.stripe_charge_refund_event_id === "string" && row.stripe_charge_refund_event_id.length > 0,
      receipt_sent_at: (row.receipt_sent_at as string | null) ?? null,
      updated_at: (row.updated_at as string | null) ?? null,
    })),
    ...(legacyRows ?? []).map((row) => ({
      id: row.id as string,
      charge_type: row.charge_type as ManualFeeChargeType,
      status: row.status as string,
      amount_cents: row.amount_cents as number,
      currency: row.currency as string,
      created_at: row.created_at as string,
      stripe_payment_intent_id:
        (row.stripe_payment_intent_id as string | null) ?? null,
      stripe_charge_id: (row.stripe_charge_id as string | null) ?? null,
      stripe_status: (row.stripe_status as string | null) ?? null,
      charged_at: (row.charged_at as string | null) ?? null,
      failed_at: (row.failed_at as string | null) ?? null,
      failure_code: (row.failure_code as string | null) ?? null,
      failure_message: (row.failure_message as string | null) ?? null,
      cancelled_at: (row.cancelled_at as string | null) ?? null,
      cancelled_reason: (row.cancelled_reason as string | null) ?? null,
    })),
  ].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  const oneFee = feePrepareBlock(existingAttempts, serverChargeType, new Date());
  if (oneFee) reasons.push(oneFee);

  if (
    reasons.length === 0 &&
    appointmentSummary &&
    clientSummary &&
    cardSummary &&
    cardPaymentMethodId &&
    cardAuthorizationSummary &&
    policyAckSummary &&
    policyAckId &&
    policySnapshotHash &&
    amountCents != null &&
    feeBasis &&
    currency
  ) {
    return {
      eligible: true,
      cardPaymentMethodId,
      cardAuthorizationSignatureId: cardAuthorizationSummary.signature_id,
      policyAcknowledgementId: policyAckId,
      policySnapshotHash,
      amountCents,
      feeBasis,
      currency,
      timingClassification: serverChargeType === "late_cancel" ? "system_derived" : "practitioner_asserted",
      appointment: appointmentSummary,
      client: clientSummary,
      card: cardSummary,
      cardAuthorization: cardAuthorizationSummary,
      policyAcknowledgement: policyAckSummary,
      existingAttempts,
    };
  }
  return {
    eligible: false,
    blockingReasons: reasons,
    appointment: appointmentSummary,
    client: clientSummary,
    card: cardSummary,
    cardAuthorization: cardAuthorizationSummary,
    policyAcknowledgement: policyAckSummary,
    amountCents,
    feeBasis,
    noFeeOwed,
    currency,
    timingClassification: serverChargeType === "late_cancel" ? "system_derived" : "practitioner_asserted",
    existingAttempts,
  };
}
