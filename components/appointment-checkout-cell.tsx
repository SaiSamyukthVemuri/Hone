import { DashboardCheckoutEntry } from "@/components/dashboard-checkout-entry";
import { BilledPaymentEntry, billedEntryState } from "@/components/billed-payment-entry";
import { CheckoutButton } from "@/components/checkout-button";
import { PaymentBadge } from "@/components/payment-badge";
import type { CardOnFileStatus } from "@/lib/payment-methods/card-on-file";
import type { AppointmentPaymentState } from "@/lib/billing/appointment-payment-state";
import { COLLECT_BALANCE_LABEL, PAYMENT_NOT_CONFIRMED_LABEL, PART_PAID_LABEL, partPaidText, type PartPaid, unconfirmedText } from "@/lib/billing/part-paid";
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

const BALANCE_LEFT: ReadonlySet<AppointmentPaymentState> = new Set(["settled_cash_part", "settled_e_transfer_part", "settled_other_part", "settled_collected_none"]);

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
  partPaid?: PartPaid | null;
  unconfirmedCents?: number;
  // Security: clients can see the dashboard, so it sends only that a visit is part paid and never the amounts.
  isPartPaid?: boolean;
};

export function AppointmentCheckoutCell({ dashboardStartsAt, dashboardVisitLabel, dashboardCardOnFile, dashboardChartOpenable, buttonClassName, refundReviewedNote, partPaid, unconfirmedCents = 0, isPartPaid, ...visit }: AppointmentCheckoutProps) {
  const decision = <AppointmentCheckoutOutcome {...visit} buttonClassName={buttonClassName} isPartPaid={isPartPaid || Boolean(partPaid)} />;
  const reviewedNote = visit.paymentState === "refund_needs_review" ? null : refundReviewedNote;
  // Constraint: one fixed wrapper, so a balance arriving mid-checkout never closes the open payment panel.
  const outcome = (
    <span className={partPaid || unconfirmedCents > 0 || reviewedNote ? "inline-flex flex-wrap items-center gap-2" : "contents"}>
      {decision}
      {partPaid ? <span data-testid="appointment-part-paid" className="text-xs tabular-nums text-neutral-700 dark:text-neutral-300">{partPaidText(partPaid)}</span> : null}
      {!partPaid && unconfirmedCents > 0 ? <span data-testid="appointment-unconfirmed" className="text-xs tabular-nums text-neutral-700 dark:text-neutral-300">{unconfirmedText(unconfirmedCents)}</span> : null}
      {reviewedNote ? <span data-testid="appointment-payment-refund-reviewed" className="text-xs text-neutral-600 dark:text-neutral-400">{reviewedNote}</span> : null}
    </span>
  );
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

function AppointmentCheckoutOutcome({ appointmentId, status, paymentState, buttonClassName, billed, isPartPaid }: AppointmentCheckoutProps) {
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
    const owes = paymentState === "settled_owing";
    if (!owes && !BALANCE_LEFT.has(paymentState)) return badge;

    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        {badge}
        <CheckoutButton
          appointmentId={appointmentId}
          status={status}
          className={buttonClassName}
          variant="compact"
          label={owes ? undefined : COLLECT_BALANCE_LABEL}
        />
      </span>
    );
  }

  if (paymentState === "refund_pending") return <PaymentBadge testId="appointment-payment-refund_pending" label={REFUND_PENDING_LABEL} tone="warning" />;
  if (paymentState === "refund_action") return <PaymentBadge testId="appointment-payment-refund_action" label={REFUND_ACTION_HEADING} tone="warning" />;
  if (paymentState === "refund_needs_review") return <PaymentBadge testId="appointment-payment-refund_needs_review" label={REFUND_REVIEW_HEADING} tone="warning" />;
  if (paymentState === "payment_not_confirmed") return <PaymentBadge testId="appointment-payment-not-confirmed" label={PAYMENT_NOT_CONFIRMED_LABEL} tone="warning" />;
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
        <PaymentBadge testId={isPartPaid ? "appointment-billed-part-paid" : "appointment-not-paid-yet"} label={isPartPaid ? PART_PAID_LABEL : "Not paid yet"} />
        <CheckoutButton appointmentId={appointmentId} status={status} className={buttonClassName} variant="compact" />
      </span>
    );
  }

  return (
    <CheckoutButton appointmentId={appointmentId} status={status} className={buttonClassName} variant="compact" />
  );
}
