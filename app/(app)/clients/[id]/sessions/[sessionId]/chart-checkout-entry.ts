import type { AppointmentPaymentState } from "@/lib/billing/appointment-payment-state";
import type { SessionPaymentEligibility } from "@/lib/billing/session-payment-types";
import { REFUND_PENDING_LABEL } from "@/lib/billing/visit-money";
import { REFUND_ACTION_HEADING, REFUND_REVIEW_HEADING } from "@/lib/payments/payment-summary-presenter";

const OWED: ReadonlySet<AppointmentPaymentState> = new Set(["chargeable", "no_session", "settled_owing"]);

// Constraint: until #2247 adds finish-then-checkout here, a visit that is not completed gets no chart checkout.
export function chartCheckoutAppointmentId(
  eligibility: SessionPaymentEligibility | null,
  paymentState: AppointmentPaymentState | null,
): string | null {
  const appointment = eligibility?.appointment;
  if (!appointment?.id || appointment.status !== "completed") return null;
  return paymentState && OWED.has(paymentState) ? appointment.id : null;
}

export function chartPaymentBadge(state: AppointmentPaymentState | null): string | null {
  if (!state || state === "unavailable") return null;
  if (OWED.has(state)) return "Payment due";
  if (state === "settled_waived") return "Waived";
  if (state === "free") return "No payment due";
  if (state === "settled_collected_none") return "Nothing collected";
  if (state === "processing") return "Processing";
  if (state === "settled_cash_part" || state === "settled_e_transfer_part" || state === "settled_other_part") return "Part paid";
  if (state === "paid" || state === "settled_cash" || state === "settled_e_transfer" || state === "settled_other") return "Paid";
  if (state === "refunded" || state === "refunded_full") return "Refunded";
  if (state === "refund_action") return REFUND_ACTION_HEADING;
  if (state === "refund_needs_review" || state === "refund_review") return REFUND_REVIEW_HEADING;
  if (state === "refund_pending") return REFUND_PENDING_LABEL;
  return null;
}
