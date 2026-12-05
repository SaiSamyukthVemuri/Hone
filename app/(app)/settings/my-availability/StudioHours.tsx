import type { ReactNode } from "react";
import type { EffectiveDay } from "@/lib/booking/practitioner-availability";
import { formatClockLabel, type TimeFormat } from "@/lib/booking/tz";

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

// HON-48: the studio's weekly hours, read only, for a practitioner on My
// availability. Only the owner edits them (Settings, Availability). `week` is
// the studio-wide week (computeEffectiveWeek over studio-wide rows only), so a
// day without a row reads as closed, the same rule the booking engine uses.
export function StudioHours({
  week,
  timeFormat,
  children,
}: {
  week: EffectiveDay[];
  timeFormat: TimeFormat;
  children: ReactNode;
}) {
  return (
    <section data-testid="studio-hours" aria-labelledby="studio-hours-heading" className="flex flex-col gap-3">
      <div>
        <h3 id="studio-hours-heading" className="text-lg font-medium">Studio hours</h3>
        <p className="mt-1 text-sm text-neutral-500">{children}</p>
      </div>
      <dl className="divide-y divide-neutral-200 rounded-lg border border-neutral-200 text-sm dark:divide-neutral-800 dark:border-neutral-800">
        {week.map((d) => (
          <div key={d.day_of_week} className="flex items-center justify-between gap-4 px-3 py-2">
            <dt className="font-medium">{DAY_NAMES[d.day_of_week]}</dt>
            <dd className="text-neutral-600 dark:text-neutral-400">
              {d.is_open && d.open_time && d.close_time
                ? `${formatClockLabel(d.open_time, timeFormat)} – ${formatClockLabel(d.close_time, timeFormat)}`
                : "Closed"}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
