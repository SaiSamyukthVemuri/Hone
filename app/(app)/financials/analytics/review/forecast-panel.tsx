import { currencyLabel } from "@/lib/billing/payment-jurisdiction";
import { formatWhole } from "@/lib/business-analytics/money-format";
import type { ForecastRead } from "@/lib/business-analytics/server/service-forecast";
import { SaveForecast } from "./save-forecast";

const hourText = (m: number) => Math.round(m / 6) / 10 + " h";
const panel = "min-w-0 space-y-3 rounded-xl border border-line bg-surface p-4";

export function ForecastPanel({ read }: { read: ForecastRead }) {
  if (!read.ok) return <p role="status" className={panel}>The forecast needs complete appointments, services, durations and outcomes. Check your calendar and try again.</p>;
  const { scenarios, currency } = read;
  const money = (cents: number | null) => currency && cents !== null ? formatWhole(cents) + " " + currencyLabel(currency) : "Not available";
  return <div className="space-y-5">
    <section className="space-y-3">
      <h2 className="text-xl font-semibold tracking-tight">Service value forecast</h2>
      <p className="text-sm text-fg-muted">Starting tomorrow, across all services at current list prices. These scenarios include existing bookings and assume recent demand continues. They exclude discounts, fees, tips, taxes and refunds. See Statements for actual payments.</p>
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
      <summary className="cursor-pointer">How Hone estimates service value</summary>
      <p className="mt-2 text-sm text-fg-muted">Hone samples 500 schedules using matching weekdays from the past 12 weeks. It adjusts confirmed hours for missed and cancelled visits, then fills gaps up to estimated demand. Low, typical and high show the 10th, 50th and 90th percentiles. Staffing, holidays and changes in hours can affect results.</p>
    </details>
  </div>;
}
