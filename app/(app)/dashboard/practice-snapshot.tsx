import { PendingLink } from "@/components/pending-link";
import { DataDot } from "@/components/ui/data-dot";
import type { DataTone } from "@/components/ui/data-tone";
import { SEGMENT_TRACK, segmentClass } from "@/components/ui/segmented-control";
import { dashboardDayHref } from "@/lib/dashboard/day-navigation";
import type { PracticeDashboardMetrics } from "@/lib/dashboard/practice-metrics";
import type { ReportingPeriod } from "@/lib/booking/reporting-period";

const PERIODS: Array<{ key: ReportingPeriod; label: string }> = [
  { key: "today", label: "Today" },
  { key: "week", label: "This week" },
  { key: "month", label: "This month" },
];

function formatCad(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function Card({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-4">
      <h3 className="text-sm font-semibold text-fg">
        {title}
      </h3>
      {children}
    </section>
  );
}

function Stat({ label, value, tone }: { label: string; value: string | number; tone?: DataTone }) {
  return (
    <div className="flex items-baseline justify-between gap-2 text-sm">
      <span className="flex items-center gap-2 text-fg-muted">{tone ? <DataDot tone={tone} /> : null}{label}</span>
      <span className="font-medium tabular-nums">{value}</span>
    </div>
  );
}

export function PracticeSnapshot({
  metrics,
  livemode = false,
  selectedDay,
  todayLocal,
  who = null,
  staffManaged = false,
  children,
}: {
  metrics: PracticeDashboardMetrics;
  livemode?: boolean;
  selectedDay: string;
  todayLocal: string;
  who?: string | null;
  staffManaged?: boolean;
  children?: React.ReactNode;
}) {
  const a = metrics.appointments;
  const money = metrics.money;
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-medium">Practice snapshot</h2>
      <div role="group" aria-label="Reporting period" className={SEGMENT_TRACK}>
        {PERIODS.map((p) => (
          <PendingLink
            key={p.key}
            href={dashboardDayHref({ day: selectedDay, todayLocal, period: p.key, who })}
            scroll={false}
            pendingLabel="Loading period…"
            aria-current={metrics.period === p.key ? "page" : undefined}
            className={segmentClass(metrics.period === p.key)}
          >
            {p.label}
          </PendingLink>
        ))}
      </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Card title={`Appointments ${metrics.periodLabel}`}>
          <p className="text-2xl font-semibold tabular-nums tracking-tight">{a.total}</p>
          <p className="text-xs text-fg-muted">
            {a.total === 1 ? "appointment" : "appointments"}{" "}
            {metrics.periodLabel}
          </p>
          <Stat label="Completed" tone="positive" value={a.completed} />
          <Stat label="Upcoming" tone="result" value={a.upcoming} />
          <Stat label="Cancelled" tone="neutral" value={a.cancelled} />
          <Stat label="No-shows" tone={a.noShows > 0 ? "attention" : "neutral"} value={a.noShows} />
          {!staffManaged && (
            <Stat label="Late cancellations" tone={a.lateCancellations > 0 ? "attention" : "neutral"} value={a.lateCancellations} />
          )}
        </Card>

        {money && (
          <Card title="Service value">
            <Stat
              label="Booked service value"
              value={formatCad(money.bookedValueCents)}
            />
            <Stat
              label="Completed service value"
              value={formatCad(money.completedValueCents)}
            />
            <p className="text-xs text-fg-muted">
              Values are based on booked service prices, not collected live
              payments.
            </p>
          </Card>
        )}

        {money && (
          <Card title="Payments">
            <Stat label="Live payments" value={livemode ? "On" : "Off"} />
            {!livemode && <Stat label="Test payments" value="Available" />}
            {!livemode && (
              <Stat label="Collected revenue" value="Not enabled yet" />
            )}
            <div className="mt-1 border-t border-line pt-2">
              <p className="text-xs font-medium text-fg-muted">
                {livemode ? "Live payments" : "Test mode only"} (
                {metrics.periodLabel})
              </p>
              <Stat
                label={livemode ? "Payments charged" : "Test payments charged"}
                value={money.testPayments.charged}
              />
              <Stat
                label={livemode ? "Refunds" : "Test refunds"}
                value={money.testPayments.refunds}
              />
            </div>
            {!livemode && (
              <p className="text-xs text-fg-muted">
                Collected revenue will appear after live payments are enabled.
              </p>
            )}
          </Card>
        )}
      </div>
      {children}
    </section>
  );
}

export function ChartedWithin24hCard({ metrics }: { metrics: PracticeDashboardMetrics }) {
  return (
        <Card title="Charted within 24h">
          {metrics.chartedWithin24h.completedCount === 0 ? (
            <>
              <p className="text-sm text-fg-muted">
                No recent completed sessions yet.
              </p>
              <p className="text-xs text-fg-muted">
                Once appointments are completed, this shows how many were
                charted within 24 hours (last 7 days).
              </p>
            </>
          ) : (
            <>
              <p className="text-2xl font-semibold tabular-nums tracking-tight">
                {metrics.chartedWithin24h.chartedWithin24hCount}/
                {metrics.chartedWithin24h.completedCount}
              </p>
              <p className="text-xs text-fg-muted">
                Recently completed sessions with charting saved within 24
                hours (last 7 days).
              </p>
            </>
          )}
          <p className="text-xs text-fg-muted">
            Keeps Before Today and Treatment Intelligence current.
          </p>
        </Card>
  );
}
