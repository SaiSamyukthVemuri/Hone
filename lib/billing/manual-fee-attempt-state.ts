import { isPreparedChargeExpired, isRecordedExpiry } from "@/lib/billing/prepared-charge-expiry-rule";
import { refundDisplayState, type RefundDisplay } from "@/lib/billing/refund-display-state";
import { REFUND_ACTION_HEADING, REFUND_REVIEW_HEADING } from "@/lib/payments/payment-summary-presenter";

export type FeeAttemptStateKind =
  | "ready"
  | "pending"
  | "unclear"
  | "succeeded"
  | "failed"
  | "needs_action"
  | "cancelled"
  | "expired";

export type FeeAttemptStateInput = {
  status: string | null | undefined;
  failure_code?: string | null;
  has_payment_intent?: boolean;
  charged_at?: string | null;
  stripe_status?: string | null;
  stripe_charge_id?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
  cancelled_reason?: string | null;
};

export type FeeAttemptState = {
  kind: FeeAttemptStateKind;
  label: string;
  blocksNewCharge: boolean;
  mayRefreshCharge: boolean;
  mayCloseDeclined?: boolean;
};

export const STRIPE_NO_INTENT_CREATED = "no_intent_created";

export const FEE_PENDING_WINDOW_MS = 10 * 60 * 1000;

export const FEE_UNCLEAR_MESSAGE =
  "Charge status is unclear. Do not charge again until this is checked.";

export function feeAttemptState(a: FeeAttemptStateInput, now: Date): FeeAttemptState {
  if (isPreparedChargeExpired({ status: a.status, created_at: a.created_at }, now.getTime()) || isRecordedExpiry(a)) {
    return { kind: "expired", label: "Expired", blocksNewCharge: false, mayRefreshCharge: false };
  }
  switch (a.status) {
    case "ready":
      return { kind: "ready", label: "Ready to charge", blocksNewCharge: true, mayRefreshCharge: false };
    case "succeeded":
      return { kind: "succeeded", label: "Charged", blocksNewCharge: true, mayRefreshCharge: false };
    case "cancelled":
      return { kind: "cancelled", label: "Cancelled before charging", blocksNewCharge: false, mayRefreshCharge: false };
    case "failed": {
      // Constraint: free the appointment only when stored provider facts prove nothing can collect.
      const uncaptured = !a.charged_at && !a.stripe_charge_id;
      const proven =
        uncaptured &&
        ((a.stripe_status === "canceled" && !!a.has_payment_intent) ||
          (a.stripe_status === STRIPE_NO_INTENT_CREATED && !a.has_payment_intent));
      if (!proven) {
        return {
          kind: "unclear",
          label: "Charge status unclear",
          blocksNewCharge: true,
          mayRefreshCharge: false,
          mayCloseDeclined: uncaptured && !!a.has_payment_intent,
        };
      }
      if (a.failure_code === "requires_action_canceled") {
        return {
          kind: "needs_action",
          label: "Cancelled: nothing was taken. You can prepare a new fee.",
          blocksNewCharge: false,
          mayRefreshCharge: false,
        };
      }
      return { kind: "failed", label: "Charge failed", blocksNewCharge: false, mayRefreshCharge: false };
    }
    case "pending_stripe": {
      const t = a.updated_at ? Date.parse(a.updated_at) : Number.NaN;
      const age = now.getTime() - t;
      if (Number.isFinite(t) && age >= 0 && age <= FEE_PENDING_WINDOW_MS) {
        return { kind: "pending", label: "Charge pending", blocksNewCharge: true, mayRefreshCharge: true };
      }
      return { kind: "unclear", label: "Charge status unclear", blocksNewCharge: true, mayRefreshCharge: false };
    }
    default:
      return { kind: "unclear", label: "Charge status unclear", blocksNewCharge: true, mayRefreshCharge: false };
  }
}

export type FeeRefundInput = {
  status: string | null | undefined;
  amount_cents: number | null | undefined;
  refund_status?: string | null;
  refund_amount_cents?: number | null;
  stripe_refund_status?: string | null;
  stripe_refund_id?: string | null;
  cumulative_full_refund_verified?: boolean;
};

export function feeRefund(a: FeeRefundInput): { display: RefundDisplay; line: string | null } {
  const display = refundDisplayState({
    chargeStatus: a.status ?? null,
    amountCents: typeof a.amount_cents === "number" ? a.amount_cents : null,
    refundStatus: a.refund_status ?? null,
    refundAmountCents: typeof a.refund_amount_cents === "number" ? a.refund_amount_cents : null,
    providerRefundStatus: a.stripe_refund_status ?? null,
    stripeRefundId: a.stripe_refund_id ?? null,
    cumulativeFullRefundVerified: a.cumulative_full_refund_verified === true,
  });
  switch (display.kind) {
    case "refunded":
      return { display, line: "Refunded" };
    case "pending":
      return { display, line: "Refund processing" };
    case "needs_action":
      return { display, line: REFUND_ACTION_HEADING };
    case "failed":
      return { display, line: "Refund did not go through" };
    case "needs_review":
    case "unclear":
      return { display, line: REFUND_REVIEW_HEADING };
    case "not_refunded":
      return { display, line: null };
  }
}
