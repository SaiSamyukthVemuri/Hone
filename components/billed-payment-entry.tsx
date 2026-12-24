import { CheckoutButton } from "@/components/checkout-button";
import { PaymentBadge } from "@/components/payment-badge";
import type { AppointmentPaymentState } from "@/lib/billing/appointment-payment-state";
import { REFUND_PENDING_LABEL } from "@/lib/billing/visit-money";
import { REFUND_ACTION_HEADING, REFUND_REVIEW_HEADING } from "@/lib/payments/payment-summary-presenter";

export const REFUND_REVIEW_BADGE = "Stripe refund awaiting owner confirmation";
const UNSETTLED_REFUND_WORDS: Partial<Record<AppointmentPaymentState, string>> = {
  refund_needs_review: REFUND_REVIEW_HEADING,
  refund_action: REFUND_ACTION_HEADING,
  refund_pending: REFUND_PENDING_LABEL,
};
export function billedEntryState(state: AppointmentPaymentState): boolean {
  return state === "paid" || state === "unavailable" || state === "refund_review" || state in UNSETTLED_REFUND_WORDS;
}

export function BilledPaymentEntry({ appointmentId, status, state, buttonClassName }: { appointmentId: string; status: string | null; state: AppointmentPaymentState; buttonClassName?: string }) {
  const refund = UNSETTLED_REFUND_WORDS[state];
  const badge = state === "paid" ? <PaymentBadge testId="appointment-payment-paid" label="Paid" tone="success" />
    : refund ? <PaymentBadge testId={`appointment-payment-${state}`} label={refund} tone="warning" />
    : state === "refund_review" ? <PaymentBadge testId="appointment-payment-refund-review" label={REFUND_REVIEW_BADGE} tone="warning" />
    : <PaymentBadge testId="appointment-payment-unavailable" label="Payment status unavailable" />;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {badge}
      <CheckoutButton appointmentId={appointmentId} status={status} className={buttonClassName} variant="compact" label="Manage payments" />
    </span>
  );
}
