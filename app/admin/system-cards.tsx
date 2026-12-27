import { FormattedDateTime } from "@/components/formatted-date-time";
import type { ReminderSchedulerStatus } from "@/lib/cron/reminder-heartbeat";
import type { PlatformPaymentSummary } from "@/lib/payments/admin-payment-status";

export function PaymentsBanner({ summary }: { summary: PlatformPaymentSummary }) {
  const live = summary.runtimeMode === "live";
  return (
    <div
      role="note"
      className={`rounded-lg border px-4 py-3 text-sm ${
        live
          ? "border-danger-fg/30 bg-danger-surface text-danger-fg"
          : "border-line-strong bg-surface-sunken text-fg"
      }`}
    >
      <p className="font-medium">
        Stripe runtime: {live ? "LIVE mode: real charges possible" : "test mode: no real charges"}
      </p>
      {summary.loadError ? (
        <p className="mt-1">
          Studio payment summary could not be loaded. Check the alerts on this page before
          assuming payments are healthy.
        </p>
      ) : (
        <p className="mt-1">
          Studios ({summary.studios}) in {summary.runtimeMode} mode:{" "}
          {summary.ready} ready, {summary.payoutsPending} payouts pending,{" "}
          {summary.onboarding} onboarding, {summary.notConnected} not
          connected.
        </p>
      )}
    </div>
  );
}

export function ReminderSchedulerCard({ status }: { status: ReminderSchedulerStatus }) {
  const tone =
    status.status === "healthy"
      ? "border-success-fg/30 bg-success-surface text-success-fg"
      : status.status === "degraded"
        ? "border-warning-fg/30 bg-warning-surface text-warning-fg"
        : status.status === "stale"
          ? "border-danger-fg/30 bg-danger-surface text-danger-fg"
          : "border-line-strong bg-surface-sunken text-fg";
  const label =
    status.status === "healthy"
      ? "Healthy"
      : status.status === "degraded"
        ? "Degraded"
        : status.status === "stale"
          ? "Stale"
          : "Missing";
  return (
    <section className={`rounded-lg border p-5 ${tone}`}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-medium">Reminder scheduler</h2>
        <span className="rounded px-2 py-0.5 text-xs font-semibold uppercase tracking-wide ring-1 ring-current/30">
          {label}
        </span>
      </div>
      <dl className="mt-3 grid gap-1 text-sm">
        <div className="flex flex-wrap gap-x-2">
          <dt className="opacity-70">Last successful run:</dt>
          <dd>
            {status.lastSuccessAt ? (
              <FormattedDateTime iso={status.lastSuccessAt} />
            ) : (
              "none recorded"
            )}
            {status.ageMinutes != null ? ` (${status.ageMinutes} min ago)` : ""}
          </dd>
        </div>
        <div className="flex flex-wrap gap-x-2">
          <dt className="opacity-70">Expected cadence:</dt>
          <dd>
            every {status.cadenceMinutes} minutes: external scheduler
            (cron-job.org) required
          </dd>
        </div>
        <div className="flex flex-wrap gap-x-2">
          <dt className="opacity-70">Observed cadence:</dt>
          <dd>
            {status.observedIntervalMinutes != null ? (
              <>
                {status.observedIntervalMinutes} min between the last two runs
              </>
            ) : (
              "not yet measured (needs two recorded runs)"
            )}
          </dd>
        </div>
        <div className="flex flex-wrap gap-x-2">
          <dt className="opacity-70">Health thresholds:</dt>
          <dd>
            degraded over {status.degradedAfterMinutes} min, stale over{" "}
            {status.staleAfterMinutes} min
          </dd>
        </div>
      </dl>
      {status.status !== "healthy" && (
        <p className="mt-3 max-w-prose text-sm">
          {status.status === "missing"
            ? "No successful reminder run recorded recently. "
            : status.failingAxis === "cadence"
              ? `The scheduler is still firing (last success ${status.ageMinutes} min ago) but too slowly: the last two runs were ${status.observedIntervalMinutes} minutes apart, and the 2h reminder window is only ${status.degradedAfterMinutes} minutes wide. `
              : status.failingAxis === "both"
                ? `Last success was ${status.ageMinutes} min ago and the last two runs were ${status.observedIntervalMinutes} minutes apart. `
                : `Last success was ${status.ageMinutes} min ago, past the ${status.status === "degraded" ? status.degradedAfterMinutes : status.staleAfterMinutes}-minute threshold. `}
          Confirm the external scheduler is enabled and calling{" "}
          <code>GET /api/cron/appointment-reminders</code> every{" "}
          {status.cadenceMinutes} min with the{" "}
          <code>Authorization: Bearer $CRON_SECRET</code> header, then check
          the alerts on this page for run failures.
        </p>
      )}
    </section>
  );
}
