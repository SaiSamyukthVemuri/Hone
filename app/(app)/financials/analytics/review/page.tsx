import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { formatExact } from "@/lib/business-analytics/money-format";
import { loadMonthlyReview } from "@/lib/business-analytics/server/monthly-review";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { ClientValue } from "./client-value";
import { loadServiceForecast } from "@/lib/business-analytics/server/service-forecast";
import { ForecastPanel } from "./forecast-panel";
import { ForecastCheck } from "./forecast-check";
import { PendingGetForm, PendingSubmit } from "@/components/pending-get-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Monthly review" };

const titles = { bookings: "Appointments", cancellations: "Cancellation rate", refunds: "Refunds", collections: "Net collected" };
const states = { low: "Below usual", high: "Above usual", usual: "Within usual range", unavailable: "Insufficient history" };
const sourceLink = <PendingLink href="/financials/analytics/sources" className={buttonClasses({ variant: "quiet", className: "inline-flex items-center" })}>Back to Sources</PendingLink>;

export default async function MonthlyReview({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const identity = await requirePractitionerWithStudio();
  const { practitioner, studio } = identity;
  if (practitioner.role !== "owner" || !practitioner.active || practitioner.studio_id !== studio.id) return <p>Only the studio owner can see the monthly review.</p>;
  const params = await searchParams;
  const now = new Date();
  const result = await loadMonthlyReview(identity, params.month, now);
  if (!result) return <div className="space-y-3">
    <h1 className="text-2xl font-semibold">Monthly review</h1>
    <p role="alert">Hone needs a closed month and a complete appointment history. Check for missing clients or duplicate records and try again.</p>
    {sourceLink}
  </div>;

  const { month, lastMonth, quality, report, currency } = result;
  const projection = currency && report && params.forecast === "1"
    ? await loadServiceForecast(practitioner, studio, now, currency)
    : null;
  const issues = [
    ["Additional completed appointments for the same client and start time", quality.overlaps],
    ["Past appointments awaiting an outcome", quality.unresolved],
    ["Completed visits without a service", quality.missingService],
    ["Completed visits without a usable duration", quality.missingDuration],
    ...(report ? [
      ["New clients without a source this month", report.missingSource],
      ["Appointments with uncertain payments in this analysis", report.uncertainMoney],
    ] : []),
  ] as const;
  return <div className="mx-auto max-w-5xl space-y-8">
    <header className="space-y-3">
      {sourceLink}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Monthly review</h1>
          <p className="text-sm text-fg-muted">{month} · Whole studio · {currency?.toUpperCase() ?? "Currency unavailable"}</p>
        </div>
        <PendingGetForm className="flex flex-wrap items-end gap-2" action="/financials/analytics/review">
          <FieldLabel label="Review month"><input className={fieldControlClass()} type="month" name="month" defaultValue={month} key={month} required max={lastMonth} /></FieldLabel>
          <PendingSubmit className={buttonClasses()}>Review month</PendingSubmit>
        </PendingGetForm>
      </div>
    </header>
    <section className="space-y-2 border-y border-line py-4 text-sm">
      <h2 className="font-semibold">Data quality</h2>
      <p className="text-fg-muted">{quality.appointments} appointments checked before {result.today} in {studio.timezone}.</p>
      {issues.every(([, count]) => count === 0) ? <p>No gaps found in these checks.</p> :
        <ul>{issues.filter(([, count]) => count !== 0).map(([label, count]) =>
          <li key={label} className="flex justify-between gap-3 py-1"><span>{label}</span><strong>{count ?? "Unavailable"}</strong></li>)}</ul>}
      {!!quality.unresolved && <p>Totals may change when outstanding visits are closed.</p>}
    </section>
    {!report ? <p role="alert">Review the overlapping visits in Calendar. Totals are withheld to avoid double counting.</p> : <>
      <section className="space-y-4">
        <h2 className="text-xl font-semibold tracking-tight">What changed in {month}</h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{report.changes.map(change => {
          const fmt = (n: number) => change.unit === "percent" ? n.toFixed(1) + "%" : change.unit === "cents" ? formatExact(n) : String(n);
          return <div key={change.key} className="space-y-1">
            <h3 className="text-sm text-fg-muted">{titles[change.key]}</h3>
            {change.actual !== null && <>
              <p className="text-2xl font-semibold tabular-nums">{fmt(change.actual)}</p>
              <p className="text-sm text-fg-muted">Usual {fmt(change.usual)}</p>
            </>}
            <p className={change.state === "low" || change.state === "high" ? "text-sm font-semibold" : "text-sm text-fg-muted"}>{states[change.state]}</p>
          </div>;
        })}</div>
        <p className="max-w-3xl text-sm text-fg-muted">By scheduled date, including cancelled and missed appointments. The baseline uses the previous six months with at least 10 appointments each and adjusts totals for month length. Net collected includes fees and deducts refunds once. Incomplete comparisons stay hidden.</p>
      </section>
      {report.channels ? <ClientValue key={month} channels={report.channels} month={month} showSpend={!!currency} /> : <p>Source history could not be verified. Try again.</p>}
      {currency && (projection
        ? <ForecastPanel read={projection} />
        : <PendingLink prefetch={false} href={"/financials/analytics/review?month=" + month + "&forecast=1"} className={buttonClasses({ variant: "quiet", className: "inline-flex items-center" })}>Forecast upcoming service value</PendingLink>)}
      {currency && <ForecastCheck />}
    </>}
  </div>;
}
