import { CheckoutButton } from "@/components/checkout-button";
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
  const badge = state === "paid" ? (
    <span data-testid="appointment-payment-paid" className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-medium text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">
      <span aria-hidden>✓</span> Paid
    </span>
  ) : UNSETTLED_REFUND_WORDS[state] ? (
    <span data-testid={`appointment-payment-${state}`} className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-900 dark:bg-amber-900/40 dark:text-amber-100">
      {UNSETTLED_REFUND_WORDS[state]}
    </span>
  ) : state === "refund_review" ? (
    <span data-testid="appointment-payment-refund-review" className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-900 dark:bg-amber-900/40 dark:text-amber-100">
      {REFUND_REVIEW_BADGE}
    </span>
  ) : (
    <span data-testid="appointment-payment-unavailable" className="inline-flex items-center rounded-full bg-neutral-100 px-2.5 py-1 text-xs font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400">
      Payment status unavailable
    </span>
  );
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {badge}
      <CheckoutButton appointmentId={appointmentId} status={status} className={buttonClassName} variant="compact" label="Manage payments" />
    </span>
  );
}
