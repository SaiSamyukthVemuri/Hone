export type ManualFeeChargeType = "late_cancel" | "no_show";

// Security: narrower than the live-mode allowlist; only these reasons may run from a manual-fee endpoint.
export const MANUAL_FEE_CHARGE_REASONS = [
  "no_show_fee",
  "late_cancellation_fee",
] as const;

export type ManualFeeChargeReason = (typeof MANUAL_FEE_CHARGE_REASONS)[number];

export function isManualFeeChargeReason(
  reason: string | null | undefined,
): reason is ManualFeeChargeReason {
  return (
    reason === "no_show_fee" || reason === "late_cancellation_fee"
  );
}

export const MANUAL_FEE_AMOUNT_CEILING_CENTS = 20000;

export const MANUAL_FEE_INTERNAL_NOTE_MAX_LENGTH = 1000;

export type EligibilityAppointmentSummary = {
  id: string;
  status: "cancelled" | "no_show" | "other";
  starts_at: string;
  cancelled_at: string | null;
  created_at: string;
  service_name: string | null;
};

export type EligibilityClientSummary = {
  id: string;
  name: string;
};

export type EligibilityCardSummary = {
  id: string;
  brand: string;
  last4: string;
  exp_month: number;
  exp_year: number;
};

export type EligibilityCardAuthorizationSummary = {
  signature_id: string;
  signed_at: string;
  signature_name: string;
  template_title_snapshot: string;
};

export type EligibilityPolicyAckSummary = {
  id: string;
  acknowledged_at: string;
  policy_snapshot_hash: string;
};

export type EligibilityExistingAttemptSummary = {
  id: string;
  charge_type: ManualFeeChargeType;
  status: string;
  amount_cents: number;
  currency: string;
  created_at: string;
  stripe_payment_intent_id: string | null;
  stripe_charge_id: string | null;
  calc_mode?: "fixed" | "percent" | null;
  basis_cents?: number | null;
  percent_bp?: number | null;
  stripe_status?: string | null;
  charged_at: string | null;
  failed_at: string | null;
  failure_code: string | null;
  failure_message: string | null;
  cancelled_at: string | null;
  cancelled_reason: string | null;
  refund_status?: string | null;
  refund_amount_cents?: number | null;
  refunded_at?: string | null;
  stripe_refund_status?: string | null;
  stripe_refund_id?: string | null;
  cumulative_full_refund_verified?: boolean;
  receipt_sent_at?: string | null;
  updated_at?: string | null;
};

export type ManualFeeBasis =
  | { calcMode: "fixed"; basisCents: null; percentBp: null }
  | { calcMode: "percent"; basisCents: number; percentBp: number };

export type ManualFeeEligibility =
  | {
      eligible: true;
      cardPaymentMethodId: string;
      cardAuthorizationSignatureId: string;
      policyAcknowledgementId: string;
      policySnapshotHash: string;
      amountCents: number;
      feeBasis: ManualFeeBasis;
      currency: string;
      timingClassification: "practitioner_asserted" | "system_derived";
      appointment: EligibilityAppointmentSummary;
      client: EligibilityClientSummary;
      card: EligibilityCardSummary;
      cardAuthorization: EligibilityCardAuthorizationSummary;
      policyAcknowledgement: EligibilityPolicyAckSummary;
      existingAttempts: EligibilityExistingAttemptSummary[];
    }
  | {
      eligible: false;
      blockingReasons: string[];
      appointment: EligibilityAppointmentSummary | null;
      client: EligibilityClientSummary | null;
      card: EligibilityCardSummary | null;
      cardAuthorization: EligibilityCardAuthorizationSummary | null;
      policyAcknowledgement: EligibilityPolicyAckSummary | null;
      amountCents: number | null;
      feeBasis: ManualFeeBasis | null;
      noFeeOwed: boolean;
      currency: string | null;
      timingClassification: "practitioner_asserted" | "system_derived";
      existingAttempts: EligibilityExistingAttemptSummary[];
    };
