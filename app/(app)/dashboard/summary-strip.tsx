import { Skeleton } from "@/components/ui/skeleton";

const CELL = "flex min-w-0 flex-wrap items-baseline gap-x-2";
const LABEL = "min-w-0 text-xs text-neutral-600 [overflow-wrap:anywhere] dark:text-neutral-400";
const VALUE = "min-w-0 text-base font-semibold tabular-nums [overflow-wrap:anywhere]";

export function SummaryStrip({
  appointmentCount,
  clientCount,
  bookedTime,
}: {
  appointmentCount: number;
  clientCount: number;
  bookedTime: string | null;
}) {
  return (
    <dl aria-label="Day summary" data-testid="dashboard-summary-strip" className="flex flex-wrap gap-x-6 gap-y-1 border-y border-neutral-200 px-4 py-2.5 dark:border-neutral-800 dark:bg-neutral-900">
      <div className={CELL}>
        <dt className={LABEL}>Appointments</dt>
        <dd className={VALUE} data-testid="summary-appointments-value">
          {appointmentCount}
        </dd>
        {appointmentCount > 0 && (
          <dd className="text-xs text-neutral-500" data-testid="summary-clients-sublabel">
            {clientCount} {clientCount === 1 ? "client" : "clients"}
          </dd>
        )}
      </div>
      <div className={CELL}>
        <dt className={LABEL}>Booked time</dt>
        <dd className={VALUE} data-testid="summary-booked-time-value">
          {bookedTime ?? <Skeleton className="h-5 w-14" />}
        </dd>
      </div>
    </dl>
  );
}
