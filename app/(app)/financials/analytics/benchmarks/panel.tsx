import { outcomes, type BenchmarkReport } from "@/lib/business-analytics/benchmarks/report";

const labels = { completed: "Completed", cancelled: "Cancelled", no_show: "No-shows" };

export function BenchmarkPanel({ report }: { report: BenchmarkReport }) {
  const { label, studio, network } = report;
  return (
    <div className="max-w-4xl space-y-5 text-fg">
      <header className="space-y-1">
        <p className="text-sm text-fg-muted">{label} · Last full month</p>
        <h1 className="text-2xl font-semibold tracking-tight">Appointment benchmarks</h1>
        {studio && studio.total > 0 && (
          <p className="text-sm text-fg-muted">{studio.total.toLocaleString("en-CA")} appointments with a recorded outcome at your studio</p>
        )}
      </header>
      {!studio ? (
        <p role="alert">We couldn’t verify all appointment outcomes. Try again later.</p>
      ) : !studio.total ? (
        <p>No completed appointments, cancellations or no-shows were recorded for this month.</p>
      ) : (
        <>
          {!network && <p className="rounded-xl bg-surface-sunken p-4 text-sm">No network comparison is available for {label}. Your studio’s results are shown below.</p>}
          <div className="divide-y divide-line rounded-xl border border-line bg-surface px-5">
            {outcomes.map(key => {
              const count = studio.counts[key];
              const rate = Math.round(count * 1000 / studio.total) / 10;
              const median = network?.[key];
              const gap = median === undefined ? null : Math.round((rate - median) * 10) / 10;
              return (
                <section key={key} className="space-y-3 py-5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h2 className="font-semibold">{labels[key]} <span className="font-normal text-fg-muted">({count})</span></h2>
                    {gap !== null && (
                      <p className="text-sm tabular-nums text-fg-muted">{gap === 0 ? "At the rounded median" :
                        `${Math.abs(gap)} percentage ${Math.abs(gap) === 1 ? "point" : "points"} ${gap > 0 ? "above" : "below"} median`}</p>
                    )}
                  </div>
                  <RateBar name="Your studio" rate={rate} />
                  {median !== undefined && <RateBar name="Network median" rate={median} muted />}
                </section>
              );
            })}
          </div>
        </>
      )}
      <details className="text-sm text-fg-muted">
        <summary className="cursor-pointer py-3 font-medium text-fg">How we calculate these rates</summary>
        <div className="max-w-2xl space-y-2">
          <p>Each rate uses completed appointments, cancellations and no-shows by scheduled start in each studio’s local time. Other statuses are excluded. Records can change after month-end.</p>
          <p>The monthly comparison requires at least 20 participating studios, each with at least 50 eligible appointments and 20 distinct clients. Your studio may be included. Each studio counts equally.</p>
          <p>We round each network median to the nearest five percentage points. The three medians may not add up to 100%. Differences reflect scheduling and recording practices as well as client behaviour. They do not measure treatment quality.</p>
        </div>
      </details>
    </div>
  );
}

function RateBar({ name, rate, muted }: { name: string; rate: number; muted?: boolean }) {
  return (
    <div className="flex items-center gap-3 text-sm">
      <span className="w-28 shrink-0">{name}</span>
      <div className="h-2 flex-1 overflow-hidden rounded-full bg-surface-sunken" aria-hidden="true">
        <div className={muted ? "h-full rounded-full bg-fg-muted" : "h-full rounded-full bg-fg"} style={{ width: rate + "%" }} />
      </div>
      <span className="w-14 text-right font-medium tabular-nums">{rate}%</span>
    </div>
  );
}
