import type { AppointmentPaymentState } from "@/lib/billing/appointment-payment-state";
import type { SessionPaymentEligibility } from "@/lib/billing/session-payment-types";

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
