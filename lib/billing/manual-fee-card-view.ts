import type {
  EligibilityExistingAttemptSummary,
  ManualFeeChargeType,
  ManualFeeEligibility,
} from "@/lib/billing/manual-fee-types";
import {
  feeAttemptState,
  feeRefund,
  type FeeAttemptStateKind,
} from "@/lib/billing/manual-fee-attempt-state";

export type FeeCardAttempt = {
  id: string;
  charge_type: ManualFeeChargeType;
  amount_cents: number;
  currency: string;
  calc: { mode: "fixed" | "percent"; basisCents: number | null; percentBp: number | null } | null;
  created_at: string;
  state: {
    kind: FeeAttemptStateKind;
    label: string;
    blocksNewCharge: boolean;
    mayRefreshCharge: boolean;
    mayCloseDeclined: boolean;
  };
  refund: { kind: string; line: string | null; mayStartRefund: boolean };
  charged_at: string | null;
  failed_at: string | null;
  failure_code: string | null;
  failure_message: string | null;
  cancelled_at: string | null;
  cancelled_reason: string | null;
  refunded_at: string | null;
  receipt_sent: boolean;
};

export type FeeCardEligibility = {
  eligible: boolean;
  blockingReasons: string[];
  amountCents: number | null;
  feeBasis: { calcMode: "fixed" | "percent"; basisCents: number | null; percentBp: number | null } | null;
  currency: string | null;
  clientName: string | null;
  serviceName: string | null;
  startsAt: string | null;
  timingClassification?: "practitioner_asserted" | "system_derived";
  card: { brand: string; last4: string } | null;
  cardAuthorizationSignedAt: string | null;
  policyAcknowledgedAt: string | null;
  attempts: FeeCardAttempt[];
};

export function projectFeeAttempt(
  a: EligibilityExistingAttemptSummary,
  now: Date,
  isOwner: boolean,
): FeeCardAttempt {
  const state = feeAttemptState(
    {
      status: a.status,
      failure_code: a.failure_code,
      has_payment_intent: !!a.stripe_payment_intent_id,
      stripe_status: a.stripe_status ?? null,
      stripe_charge_id: a.stripe_charge_id ?? null,
      charged_at: a.charged_at,
      updated_at: a.updated_at ?? null,
      created_at: a.created_at,
      cancelled_reason: a.cancelled_reason ?? null,
    },
    now,
  );
  const r = feeRefund(a);
  return {
    id: a.id,
    charge_type: a.charge_type,
    amount_cents: a.amount_cents,
    currency: a.currency,
    calc: a.calc_mode === "percent" || a.calc_mode === "fixed" ? { mode: a.calc_mode, basisCents: a.basis_cents ?? null, percentBp: a.percent_bp ?? null } : null,
    created_at: a.created_at,
    state: {
      kind: state.kind,
      label: state.label,
      blocksNewCharge: state.blocksNewCharge,
      mayRefreshCharge: state.mayRefreshCharge,
      mayCloseDeclined: isOwner && !!state.mayCloseDeclined,
    },
    refund: { kind: r.display.kind, line: r.line, mayStartRefund: isOwner && r.display.mayStartRefund },
    charged_at: a.charged_at,
    failed_at: a.failed_at,
    failure_code: a.failure_code,
    failure_message: a.failure_message,
    cancelled_at: a.cancelled_at,
    cancelled_reason: a.cancelled_reason,
    refunded_at: r.display.kind === "refunded" ? (a.refunded_at ?? null) : null,
    receipt_sent: !!a.receipt_sent_at,
  };
}

export function projectFeeEligibility(
  e: ManualFeeEligibility,
  now: Date,
  isOwner: boolean,
): FeeCardEligibility {
  return {
    eligible: e.eligible,
    blockingReasons: e.eligible ? [] : e.blockingReasons,
    amountCents: e.amountCents,
    feeBasis: e.feeBasis,
    currency: e.currency,
    clientName: e.client?.name ?? null,
    serviceName: e.appointment?.service_name ?? null,
    startsAt: e.appointment?.starts_at ?? null,
    timingClassification: e.timingClassification,
    card: e.card ? { brand: e.card.brand, last4: e.card.last4 } : null,
    cardAuthorizationSignedAt: e.cardAuthorization?.signed_at ?? null,
    policyAcknowledgedAt: e.policyAcknowledgement?.acknowledged_at ?? null,
    attempts: e.existingAttempts.map((a) => projectFeeAttempt(a, now, isOwner)),
  };
}
