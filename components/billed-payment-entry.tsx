import { CheckoutButton } from "@/components/checkout-button";
import type { AppointmentPaymentState } from "@/lib/billing/appointment-payment-state";

/** The coarse states a billed visit can be in that show a badge but no Checkout: paid, a Stripe refund awaiting the owner's confirmation, or unavailable while a card payment or refund is still with Stripe. */
export const REFUND_REVIEW_BADGE = "Stripe refund awaiting owner confirmation";
export function billedEntryState(state: AppointmentPaymentState): boolean {
  return state === "paid" || state === "unavailable" || state === "refund_review";
}

// Kept apart from AppointmentCheckoutOutcome so its branches stay one-per-state. The roster badge stays truthful; "Manage payments" opens the same checkout panel, which is the only
// place a split visit is refunded or a pending payment rechecked, so a plain badge would leave the owner no door after closing it (Codex P1 on #1827). Never offered for a visit
// without a bill, and it is not a charge control: a fully paid visit has nothing to collect.
export function BilledPaymentEntry({ appointmentId, status, state, buttonClassName }: { appointmentId: string; status: string | null; state: AppointmentPaymentState; buttonClassName?: string }) {
  const badge = state === "paid" ? (
    <span data-testid="appointment-payment-paid" className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-medium text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">
      <span aria-hidden>✓</span> Paid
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
