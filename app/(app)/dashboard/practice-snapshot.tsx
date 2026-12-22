import Link from "next/link";
import { PendingLink } from "@/components/pending-link";
import { dashboardDayHref } from "@/lib/dashboard/day-navigation";
import type { PracticeDashboardMetrics } from "@/lib/dashboard/practice-metrics";
import type { ReportingPeriod } from "@/lib/booking/reporting-period";

const PERIODS: Array<{ key: ReportingPeriod; label: string }> = [
  { key: "today", label: "Today" },
  { key: "week", label: "This week" },
  { key: "month", label: "This month" },
];

function Card({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2 rounded-lg bg-neutral-50 p-4 dark:bg-neutral-900/50">
      <h3 className="text-xs font-medium uppercase tracking-wider text-neutral-500">
        {title}
      </h3>
      {children}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="flex items-baseline justify-between gap-2 text-sm">
      <span className="text-neutral-600 dark:text-neutral-400">{label}</span>
      <span className="font-medium tabular-nums">{value}</span>
    </div>
  );
}

export function PracticeSnapshot({
  metrics,
  selectedDay,
  todayLocal,
  who = null,
  staffManaged = false,
  children,
}: {
  metrics: PracticeDashboardMetrics;
  selectedDay: string;
  todayLocal: string;
  who?: string | null;
  staffManaged?: boolean;
  children?: React.ReactNode;
}) {
  const a = metrics.appointments;
  return (
    <section className="flex flex-col gap-4 rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
      <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-medium">Practice snapshot</h2>
      <div
        role="group"
        aria-label="Reporting period"
        className="inline-flex rounded-lg border border-neutral-300 p-0.5 dark:border-neutral-700"
      >
        {PERIODS.map((p) => (
          <PendingLink
            key={p.key}
            href={dashboardDayHref({ day: selectedDay, todayLocal, period: p.key, who })}
            scroll={false}
            pendingLabel="Loading period…"
            aria-current={metrics.period === p.key ? "page" : undefined}
            className={
              metrics.period === p.key
                ? "inline-flex min-h-[40px] items-center rounded-md bg-neutral-900 px-4 text-sm font-medium text-white dark:bg-white dark:text-neutral-900"
                : "inline-flex min-h-[40px] items-center rounded-md px-4 text-sm text-neutral-700 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
            }
          >
            {p.label}
          </PendingLink>
        ))}
      </div>
      </div>

      <Card title={`Appointments ${metrics.periodLabel}`}>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:gap-10">
          <div className="shrink-0">
            <p className="text-3xl font-semibold tabular-nums">{a.total}</p>
            <p className="text-xs text-neutral-500">
              {a.total === 1 ? "appointment" : "appointments"}{" "}
              {metrics.periodLabel}
            </p>
          </div>
          <div className="grid min-w-0 flex-1 gap-x-10 gap-y-2 sm:grid-cols-2">
            <Stat label="Completed" value={a.completed} />
            <Stat label="Upcoming" value={a.upcoming} />
            <Stat label="Cancelled" value={a.cancelled} />
            <Stat label="No-shows" value={a.noShows} />
            {!staffManaged && (
              <Stat label="Late cancellations" value={a.lateCancellations} />
            )}
          </div>
        </div>
      </Card>
      {children}
    </section>
  );
}

export function ChartedWithin24hCard({ metrics }: { metrics: PracticeDashboardMetrics }) {
  return (
        <Card title="Charted within 24h">
          {metrics.chartedWithin24h.completedCount === 0 ? (
            <>
              <p className="text-sm text-neutral-500">
                No recent completed sessions yet.
              </p>
              <p className="text-[11px] text-neutral-500">
                Once appointments are completed, this shows how many were
                charted within 24 hours (last 7 days).
              </p>
            </>
          ) : (
            <>
              <p className="text-3xl font-semibold tabular-nums">
                {metrics.chartedWithin24h.chartedWithin24hCount}/
                {metrics.chartedWithin24h.completedCount}
              </p>
              <p className="text-xs text-neutral-500">
                Recently completed sessions with charting saved within 24
                hours (last 7 days).
              </p>
            </>
          )}
          <p className="text-[11px] text-neutral-500">
            Keeps Before Today and Treatment Intelligence current.
          </p>
        </Card>
  );
}
