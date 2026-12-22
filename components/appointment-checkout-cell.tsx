import { DashboardCheckoutEntry } from "@/components/dashboard-checkout-entry";
import { BilledPaymentEntry, billedEntryState } from "@/components/billed-payment-entry";
import { CheckoutButton } from "@/components/checkout-button";
import { PaymentBadge } from "@/components/payment-badge";
import type { CardOnFileStatus } from "@/lib/payment-methods/card-on-file";
import type { AppointmentPaymentState } from "@/lib/billing/appointment-payment-state";
import { REFUND_PENDING_LABEL } from "@/lib/billing/visit-money";
import { REFUND_ACTION_HEADING, REFUND_REVIEW_HEADING } from "@/lib/payments/payment-summary-presenter";

const SETTLED_LABEL: Partial<Record<AppointmentPaymentState, string>> = {
  settled_cash: "Paid · cash",
  settled_e_transfer: "Paid · e-transfer",
  settled_other: "Paid · other",
  settled_cash_part: "Part paid · cash",
  settled_e_transfer_part: "Part paid · e-transfer",
  settled_other_part: "Part paid · other",
  settled_waived: "Fee waived",
  settled_owing: "Still owes",
  settled_collected_none: "Still owes",
};

type AppointmentCheckoutProps = {
  appointmentId: string;
  status: string | null;
  paymentState: AppointmentPaymentState;
  dashboardStartsAt?: string;
  dashboardVisitLabel?: string;
  dashboardCardOnFile?: CardOnFileStatus | null;
  dashboardChartOpenable?: boolean;
  buttonClassName?: string;
  billed?: boolean;
  refundReviewedNote?: string | null;
};

export function AppointmentCheckoutCell({ dashboardStartsAt, dashboardVisitLabel, dashboardCardOnFile, dashboardChartOpenable, buttonClassName, refundReviewedNote, ...visit }: AppointmentCheckoutProps) {
  const decided = <AppointmentCheckoutOutcome {...visit} buttonClassName={buttonClassName} />;
  const outcome = refundReviewedNote && visit.paymentState !== "refund_needs_review" ? (
    <span className="inline-flex flex-wrap items-center gap-2">
      {decided}
      <span data-testid="appointment-payment-refund-reviewed" className="text-xs text-neutral-600 dark:text-neutral-400">{refundReviewedNote}</span>
    </span>
  ) : decided;
  if (dashboardStartsAt && (visit.status === "confirmed" || visit.status === "completed")) {
    return (
      <DashboardCheckoutEntry
        appointmentId={visit.appointmentId}
        startsAt={dashboardStartsAt}
        status={visit.status}
        paymentState={visit.paymentState}
        cardOnFile={dashboardCardOnFile}
        chartOpenable={dashboardChartOpenable}
        visitLabel={dashboardVisitLabel}
        buttonClassName={buttonClassName}
      >
        {outcome}
      </DashboardCheckoutEntry>
    );
  }
  return visit.status === "completed" ? outcome : null;
}

function AppointmentCheckoutOutcome({ appointmentId, status, paymentState, buttonClassName, billed }: AppointmentCheckoutProps) {
  if (billed && billedEntryState(paymentState)) {
    return <BilledPaymentEntry appointmentId={appointmentId} status={status} state={paymentState} buttonClassName={buttonClassName} />;
  }
  if (
    paymentState === "paid" ||
    paymentState === "refunded" ||
    paymentState === "refunded_full"
  ) {
    const label = paymentState === "paid" ? "Paid" : paymentState === "refunded" ? "Partly refunded" : "Refunded";
    const badge = <PaymentBadge testId={`appointment-payment-${paymentState}`} label={label} tone={paymentState === "paid" ? "success" : "neutral"} />;
    if (paymentState !== "refunded_full") return badge;

    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        {badge}
        <CheckoutButton
          appointmentId={appointmentId}
          status={status}
          className={buttonClassName}
          variant="compact"
          label="Record outcome"
        />
      </span>
    );
  }

  const settled = SETTLED_LABEL[paymentState];
  if (settled) {
    const badge = <PaymentBadge testId={`appointment-${paymentState}`} label={settled} />;
    if (paymentState !== "settled_owing") return badge;

    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        {badge}
        <CheckoutButton
          appointmentId={appointmentId}
          status={status}
          className={buttonClassName}
          variant="compact"
        />
      </span>
    );
  }

  if (paymentState === "refund_pending") return <PaymentBadge testId="appointment-payment-refund_pending" label={REFUND_PENDING_LABEL} tone="warning" />;
  if (paymentState === "refund_action") return <PaymentBadge testId="appointment-payment-refund_action" label={REFUND_ACTION_HEADING} tone="warning" />;
  if (paymentState === "refund_needs_review") return <PaymentBadge testId="appointment-payment-refund_needs_review" label={REFUND_REVIEW_HEADING} tone="warning" />;
  if (paymentState === "processing") return <PaymentBadge testId="appointment-payment-processing" label="Processing" tone="info" />;
  if (paymentState === "free") {
    return (
      <PaymentBadge testId="appointment-payment-free" label="No payment due" />
    );
  }
  if (paymentState === "unavailable") return <PaymentBadge testId="appointment-payment-unavailable" label="Payment status unavailable" />;

  if (paymentState === "chargeable") {
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <PaymentBadge testId="appointment-not-paid-yet" label="Not paid yet" />
        <CheckoutButton appointmentId={appointmentId} status={status} className={buttonClassName} variant="compact" />
      </span>
    );
  }

  return (
    <CheckoutButton appointmentId={appointmentId} status={status} className={buttonClassName} variant="compact" />
  );
}
