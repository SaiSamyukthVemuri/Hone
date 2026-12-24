import type { AppointmentPaymentState } from "@/lib/billing/appointment-payment-state";
import type { SessionPaymentEligibility } from "@/lib/billing/session-payment-types";
import { PART_PAID_LABEL, PAYMENT_NOT_CONFIRMED_LABEL } from "@/lib/billing/part-paid";
import { REFUND_PENDING_LABEL } from "@/lib/billing/visit-money";
import { REFUND_ACTION_HEADING, REFUND_REVIEW_HEADING } from "@/lib/payments/payment-summary-presenter";

const OWED: ReadonlySet<AppointmentPaymentState> = new Set(["chargeable", "no_session", "settled_owing"]);

export type ChartCheckoutEntry =
  | { kind: "checkout"; appointmentId: string }
  | { kind: "finish_and_checkout"; appointmentId: string; startsAt: string; paymentState: "chargeable" | "no_session" };

// Constraint: payment needs a completed visit, so a confirmed one is finished inside checkout.
export function chartCheckoutEntry(
  eligibility: SessionPaymentEligibility | null,
  paymentState: AppointmentPaymentState | null,
): ChartCheckoutEntry | null {
  const appointment = eligibility?.appointment;
  if (!appointment?.id || !paymentState || !OWED.has(paymentState)) return null;
  if (appointment.status === "completed") return { kind: "checkout", appointmentId: appointment.id };
  if (appointment.status !== "confirmed" || !appointment.startsAt) return null;
  return paymentState === "chargeable" || paymentState === "no_session"
    ? { kind: "finish_and_checkout", appointmentId: appointment.id, startsAt: appointment.startsAt, paymentState }
    : null;
}

export function chartPaymentBadge(state: AppointmentPaymentState | null, partPaid = false): string | null {
  if (!state || state === "unavailable") return null;
  if (partPaid) return PART_PAID_LABEL;
  if (state === "payment_not_confirmed") return PAYMENT_NOT_CONFIRMED_LABEL;
  if (OWED.has(state)) return "Payment due";
  if (state === "settled_waived") return "Waived";
  if (state === "free") return "No payment due";
  if (state === "settled_collected_none") return "Nothing collected";
  if (state === "processing") return "Processing";
  if (state === "settled_cash_part" || state === "settled_e_transfer_part" || state === "settled_other_part") return PART_PAID_LABEL;
  if (state === "paid" || state === "settled_cash" || state === "settled_e_transfer" || state === "settled_other") return "Paid";
  if (state === "refunded") return "Partly refunded";
  if (state === "refunded_full") return "Refunded";
  if (state === "refund_action") return REFUND_ACTION_HEADING;
  if (state === "refund_needs_review" || state === "refund_review") return REFUND_REVIEW_HEADING;
  if (state === "refund_pending") return REFUND_PENDING_LABEL;
  return null;
}
