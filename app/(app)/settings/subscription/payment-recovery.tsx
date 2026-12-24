import { PaymentConfirmation } from "@/components/billing/payment-confirmation";
import { PendingButton } from "@/components/pending-button";
import { buttonClasses } from "@/components/ui/button";
import { formatBillingDeadline } from "@/lib/subscriptions/billing-deadline";
import type { PaymentRecovery } from "@/lib/subscriptions/billing-overview";
import type { OwnerBilling } from "@/lib/subscriptions/owner-billing";
import { subscriptionMoney } from "@/lib/subscriptions/plans";

export const RECORDS_KEPT = "You can still view, edit and export your records, and chart visits booked before the pause.";
const panel = "mt-6 space-y-4 rounded-xl border border-line bg-surface-sunken p-4 text-sm sm:p-5";
const title = "text-base font-semibold tracking-tight";
const link = "inline-flex min-h-11 items-center font-medium underline decoration-line-strong underline-offset-4 hover:decoration-current";

export function PaymentRecoveryPanel({ billing, recovery, moreUnpaid, timezone, formatDate, pay }: {
  billing: OwnerBilling;
  recovery: PaymentRecovery | null;
  moreUnpaid: boolean;
  timezone: string;
  formatDate: (seconds: number) => string;
  pay: () => Promise<void>;
}) {
  if (recovery?.state === "settled") return <section aria-labelledby="billing-recovery" className={panel}>
    <div role="status" className="space-y-1"><h3 id="billing-recovery" className={title}>Nothing is left to pay on this invoice</h3>
      <p>Hone is updating your subscription. This usually takes a minute. If it does not change within an hour, email hello@hone.care.</p></div>
    <div className="[&_button]:min-h-11 [&_button]:cursor-pointer [&_button]:font-medium"><PaymentConfirmation /></div>
  </section>;
  const paused = billing.status === "paused";
  const voided = recovery?.state === "void";
  const bill = voided ? recovery.newer : recovery;
  const stuck = voided && !bill;
  const deadline = !paused && billing.deadline ? formatBillingDeadline(billing.deadline, timezone) : null;
  const next = bill?.nextAttempt ?? null;
  const attempt = next === null ? "None planned" : next * 1000 > Date.now() ? formatDate(next) : "Due now";
  return <section aria-labelledby="billing-recovery" className={panel}>
    <div className="space-y-1">
      <h3 id="billing-recovery" className={title}>{paused ? "New bookings and new charts are paused" : "We couldn’t collect your Hone payment"}</h3>
      {stuck ? <p>Your unpaid invoice was voided, so there is nothing to pay on it. {deadline && <>New bookings and chart entries stay available until {deadline}. </>}Email hello@hone.care so we can review your account.</p>
        : voided ? <p>Your earlier unpaid invoice was voided. {paused ? "Pay the newer invoice to resume new bookings and chart entries."
          : deadline && <>Pay the newer invoice before {deadline} to keep new bookings and chart entries available.</>}</p>
        : !paused ? deadline && <p>Pay before {deadline} to keep new bookings and chart entries available.</p>
        : billing.written_off ? <p>An earlier invoice was closed without payment. Pay it below, or email hello@hone.care so we can review your account.</p>
        : <p>Pay your overdue invoices to resume new bookings and chart entries.</p>}
    </div>
    <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
      {bill && <>
        <div><dt className="text-fg-muted">Amount due</dt><dd className="font-medium tabular-nums">{subscriptionMoney(bill.amount, bill.currency)}</dd></div>
        <div><dt className="text-fg-muted">Next automatic attempt</dt><dd className="font-medium">{attempt}</dd></div>
      </>}
      <div className="sm:col-span-2"><dt className="text-fg-muted">Your access</dt>
        <dd>{paused ? RECORDS_KEPT : "Everything works as usual until " + (stuck ? "that date" : "the payment deadline") + ". After that, new bookings and new charts pause. Your records stay open."}</dd></div>
    </dl>
    {!recovery && <p>We can’t check the amount or the next attempt with Stripe right now.</p>}
    {moreUnpaid && <p>You have more than one unpaid invoice. Pay this one first, then the next one shown here.</p>}
    {stuck ? <a href="mailto:hello@hone.care" className={buttonClasses({ variant: "primary" })}>Email Hone</a>
      : voided ? <a href={recovery.newer?.hosted} className={buttonClasses({ variant: "primary" })}>Pay outstanding invoice</a>
      : <form action={pay}><PendingButton variant="primary" busyLabel="Opening invoice…">Pay outstanding invoice</PendingButton></form>}
    {!stuck && <div className="text-fg-muted"><p>Need to use a different card? {!bill ? "A new card may not pay this invoice by itself."
      : next === null ? "A new card does not pay this invoice by itself."
      : "Stripe charges the card on your Hone plan at the next automatic attempt. To pay now, pay the invoice here."}</p>
      <a href="#billing-payment" className={link}>Go to Payment method</a></div>}
  </section>;
}
