import type { ChartedWithin24hMetrics } from "@/lib/dashboard/practice-metrics";

export function PersonalChartingCard({
  metrics,
}: {
  metrics: ChartedWithin24hMetrics | null;
}) {
  return (
    <section aria-label="Your charting" data-testid="personal-charting" className="flex flex-col gap-1 rounded-xl border border-line bg-surface p-4">
      <h2 className="text-sm font-semibold">Your charting</h2>
      {metrics === null ? (
        <p role="status" className="text-sm text-fg-muted">
          Could not load your charting figure just now.
        </p>
      ) : metrics.completedCount === 0 ? (
        <p className="text-sm text-fg-muted">No completed sessions of yours in the last 7 days.</p>
      ) : (
        <p className="text-sm text-fg-muted">
          <span className="text-2xl font-semibold tabular-nums tracking-tight text-fg">
            {metrics.chartedWithin24hCount}/{metrics.completedCount}
          </span>{" "}
          of your completed sessions were charted within 24 hours (last 7 days).
        </p>
      )}
    </section>
  );
}
