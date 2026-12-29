import { FOCUS_RING, CONTROL_MIN_TOUCH, cx } from "@/components/ui/control-base";
import { currencyLabel } from "@/lib/billing/payment-jurisdiction";
import { formatWhole } from "@/lib/business-analytics/money-format";
import type { PlanningRead } from "@/lib/business-analytics/server/planning-read";
import type { CapacityEstimate } from "@/lib/waitlist/consultation-capacity";
import { SaveForecast } from "./review/save-forecast";
import { IntakeBudget } from "./intake-budget";

const hourText = (m: number) => Math.round(m / 6) / 10 + " h";
const panel = "min-w-0 space-y-3 rounded-xl border border-line bg-surface p-4";

export function PlanningPanel({ read, capacity, waiting, service }: {
  read: PlanningRead; capacity: CapacityEstimate | null; waiting: number | null; service?: string;
}) {
  if (!read.ok) return <p role="status" className={panel}>Planning needs a complete appointment history with services, durations and final outcomes for past visits. Check the calendar and try again.</p>;
  const { intake, scenarios, currency } = read;
  const money = (cents: number | null) => currency && cents !== null ? formatWhole(cents) + " " + currencyLabel(currency) : "Not available";
  return <div className="space-y-5">
    <section className={panel}>
      <h2 className="text-xl font-semibold tracking-tight">New client capacity</h2>
      {!service ? <p>Choose a consultation to plan intake.</p> : <>
        <p className="text-sm">{service} · {intake.consultations} first consultations with 28 days of follow-up. {intake.converted} clients returned for treatment and {intake.repeated} had treatment on multiple days.</p>
        <p className="text-sm">Treatment already scheduled or completed over the 28 days starting today · {hourText(intake.bookedMinutes)}</p>
        {intake.minutesPerStart === null ? <p className="text-sm text-fg-muted">Planning needs at least 10 first consultations and 5 clients who returned for treatment.</p> :
          !capacity || waiting === null ? <p>Consultation availability or the waiting list could not be verified.</p> :
          <IntakeBudget evidence={intake} capacity={capacity} waiting={waiting} />}
      </>}
    </section>
    <section className="space-y-3">
      <h2 className="text-xl font-semibold tracking-tight">Service revenue forecast</h2>
      <p className="text-sm text-fg-muted">From tomorrow, across all services at current list prices. These scenarios include existing bookings and assume recent demand continues. They exclude discounts, fees, tips, taxes and refunds. See Statements for actual payments.</p>
      <div className="grid gap-3 md:grid-cols-2">
        {scenarios.map(({ days, booked, minutes, value }) => <section key={days} className={panel}>
          <h3 className="text-sm font-medium text-fg-muted">Next {days} days</h3>
          <p className="text-2xl font-semibold tabular-nums tracking-tight">{money(value?.typical ?? null)}</p>
          {value && currency && <p className="text-sm tabular-nums">Low {money(value.low)} · High {money(value.high)}</p>}
          {minutes && <p className="text-sm tabular-nums">Expected time · {hourText(minutes.typical)} ({hourText(minutes.low)} to {hourText(minutes.high)})</p>}
          <p className="border-t border-line pt-3 text-sm tabular-nums">Confirmed · {hourText(booked.minutes)} · {money(booked.cents)}</p>
          {!minutes ? <p className="text-sm text-fg-muted">Needs 24 completed visits across at least 8 of the last 12 weeks.</p> :
            (!currency || !value) && <p className="text-sm text-fg-muted">A service price or studio currency is missing.</p>}
        </section>)}
      </div>
      {read.forecast && <SaveForecast forecast={read.forecast} />}
    </section>
    <details className={panel}>
      <summary className={cx("cursor-pointer py-3 font-medium", FOCUS_RING, CONTROL_MIN_TOUCH)}>How planning works</summary>
      <p className="text-sm text-fg-muted">Intake uses the first completed visit observed for each client in the past 24 weeks. For the selected consultation, Hone measures treatment time over the following 28 days. A new start uses the average among clients who returned.</p>
      <p className="text-sm text-fg-muted">For each client, allow the larger of scheduled treatment time or half the previous eight weeks of treatment. For upcoming and recent first consultations, allow at least one start. Each outstanding invitation also uses one start.</p>
      <p className="text-sm text-fg-muted">{intake.linkedRate === null ? "A waitlist size estimate needs at least 20 invitations to distinct entries and 5 linked bookings, with no repeat invitations or unattributed conversions." : `Across all consultation services, ${Math.round(100 * intake.linkedRate)}% of invitations issued 29 to 168 days ago led to a linked booking that was not cancelled. Missed visits and scheduling constraints can increase the number needed.`}</p>
      <p className="text-sm text-fg-muted">Hone simulates 500 schedules by sampling the last 12 weeks, matching weekdays. It adjusts confirmed hours for cancellations and missed visits, then fills only the gap to sampled demand. Low, typical and high are the 10th, 50th and 90th percentiles. Changes in hours, staffing and holidays can move results outside this range. Your intake assumptions do not change this forecast.</p>
    </details>
  </div>;
}
