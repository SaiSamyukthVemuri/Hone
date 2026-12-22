import { DashboardCheckoutEntry } from "@/components/dashboard-checkout-entry";
import { BilledPaymentEntry, billedEntryState } from "@/components/billed-payment-entry";
import { CheckoutButton } from "@/components/checkout-button";
import type { CardOnFileStatus } from "@/lib/payment-methods/card-on-file";
import type { AppointmentPaymentState } from "@/lib/billing/appointment-payment-state";
import { PAYMENT_NOT_CONFIRMED_LABEL, PART_PAID_LABEL, partPaidText, type PartPaid } from "@/lib/billing/part-paid";
import { REFUND_PENDING_LABEL } from "@/lib/billing/visit-money";
import { REFUND_ACTION_HEADING, REFUND_REVIEW_HEADING } from "@/lib/payments/payment-summary-presenter";

const SETTLED_LABEL: Partial<Record<AppointmentPaymentState, string>> = {
  settled_cash: "Paid \u00b7 cash",
  settled_e_transfer: "Paid \u00b7 e-transfer",
  settled_other: "Paid \u00b7 other",
  settled_cash_part: "Part paid \u00b7 cash",
  settled_e_transfer_part: "Part paid \u00b7 e-transfer",
  settled_other_part: "Part paid \u00b7 other",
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
  partPaid?: PartPaid | null;
  // Security: clients can see the dashboard, so it sends only that a visit is part paid and never the amounts.
  isPartPaid?: boolean;
};

export function AppointmentCheckoutCell({ dashboardStartsAt, dashboardVisitLabel, dashboardCardOnFile, dashboardChartOpenable, buttonClassName, refundReviewedNote, partPaid, isPartPaid, ...visit }: AppointmentCheckoutProps) {
  const decision = <AppointmentCheckoutOutcome {...visit} buttonClassName={buttonClassName} isPartPaid={isPartPaid || Boolean(partPaid)} />;
  const reviewedNote = visit.paymentState === "refund_needs_review" ? null : refundReviewedNote;
  // Constraint: one fixed wrapper, so a balance arriving mid-checkout never closes the open payment panel.
  const outcome = (
    <span className={partPaid || reviewedNote ? "inline-flex flex-wrap items-center gap-2" : "contents"}>
      {decision}
      {partPaid ? <span data-testid="appointment-part-paid" className="text-xs tabular-nums text-neutral-700 dark:text-neutral-300">{partPaidText(partPaid)}</span> : null}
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
    const badge = (
      <span
        data-testid={`appointment-payment-${paymentState}`}
        className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-medium text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200"
      >
        <span aria-hidden>✓</span> {label}
      </span>
    );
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
    const badge = (
      <span
        data-testid={`appointment-${paymentState}`}
        className="inline-flex items-center rounded-full bg-neutral-100 px-2.5 py-1 text-xs font-medium text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300"
      >
        {settled}
      </span>
    );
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

  if (paymentState === "refund_pending") {
    return (
      <span
        data-testid="appointment-payment-refund_pending"
        className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-200"
      >
        {REFUND_PENDING_LABEL}
      </span>
    );
  }

  if (paymentState === "refund_action" || paymentState === "refund_needs_review") {
    return (
      <span
        data-testid={`appointment-payment-${paymentState}`}
        className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-900 dark:bg-amber-900/40 dark:text-amber-100"
      >
        {paymentState === "refund_action" ? REFUND_ACTION_HEADING : REFUND_REVIEW_HEADING}
      </span>
    );
  }

  if (paymentState === "payment_not_confirmed") {
    return (
      <span
        data-testid="appointment-payment-not-confirmed"
        className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-200"
      >
        {PAYMENT_NOT_CONFIRMED_LABEL}
      </span>
    );
  }

  if (paymentState === "processing") {
    return (
      <span
        data-testid="appointment-payment-processing"
        className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-200"
      >
        Processing
      </span>
    );
  }

  if (paymentState === "free") {
    return (
      <span
        data-testid="appointment-payment-free"
        className="inline-flex items-center rounded-full bg-neutral-100 px-2.5 py-1 text-xs font-medium text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300"
      >
        No payment due
      </span>
    );
  }

  if (paymentState === "unavailable") {
    return (
      <span
        data-testid="appointment-payment-unavailable"
        className="inline-flex items-center rounded-full bg-neutral-100 px-2.5 py-1 text-xs font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400"
      >
        Payment status unavailable
      </span>
    );
  }

  if (paymentState === "chargeable") {
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <span
          data-testid={isPartPaid ? "appointment-billed-part-paid" : "appointment-not-paid-yet"}
          className="inline-flex items-center rounded-full bg-neutral-100 px-2.5 py-1 text-xs font-medium text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300"
        >
          {isPartPaid ? PART_PAID_LABEL : "Not paid yet"}
        </span>
        <CheckoutButton appointmentId={appointmentId} status={status} variant="compact" />
      </span>
    );
  }

  return (
    <CheckoutButton appointmentId={appointmentId} status={status} variant="compact" />
  );
}
