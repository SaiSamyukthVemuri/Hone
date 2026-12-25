import { attributionSummary, actorLabel, type AppointmentAttribution } from "@/lib/appointments/booking-attribution";
import { formatTimeForStudio, type TimeFormat } from "@/lib/booking/tz";
import { formatStudioDate } from "@/lib/clients/last-visit";
import { cx } from "@/components/ui/control-base";
import { SectionLabel } from "@/components/ui/section-label";

const HISTORY_LIMIT = 6;

function when(iso: string, timeZone: string, timeFormat: TimeFormat): string | null {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  return `${formatStudioDate(iso, timeZone)}, ${formatTimeForStudio(at, timeZone, timeFormat)}`;
}

export function BookingAttributionLine({
  attribution,
  className,
}: {
  attribution: AppointmentAttribution | null | undefined;
  className?: string;
}) {
  if (!attribution) return null;
  const summary = attributionSummary(attribution);
  return (
    <p data-testid="booking-attribution" className={cx("flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-fg-muted", className)}>
      <span>{summary.booked}</span>
      {summary.latestChange && <>{" "}<span>· {summary.latestChange}</span></>}
    </p>
  );
}

export function BookingHistory({
  attribution,
  timeZone,
  timeFormat,
}: {
  attribution: AppointmentAttribution | null | undefined;
  timeZone: string;
  timeFormat: TimeFormat;
}) {
  if (!attribution) return null;
  const bookedAt = attribution.booked.at ? when(attribution.booked.at, timeZone, timeFormat) : null;
  const changes = attribution.changes.slice(-HISTORY_LIMIT);
  const hidden = attribution.changes.length - changes.length;
  return (
    <section aria-label="Booking" data-testid="booking-history" className="flex flex-col gap-2 text-sm">
      <SectionLabel as="h2">Booking</SectionLabel>
      <p className="text-fg">
        Booked by {actorLabel(attribution.booked.actor)}
        <span className="text-fg-muted">{bookedAt ? ` · ${bookedAt}` : " · Booking time unknown"}</span>
      </p>
      {changes.length > 0 && (
        <ol className="flex flex-col gap-1" aria-label="Change history">
          {hidden > 0 && <li className="text-xs text-fg-muted">{hidden} earlier {hidden === 1 ? "change" : "changes"}</li>}
          {changes.map((change, index) => {
            const at = when(change.at, timeZone, timeFormat);
            return (
              <li key={`${change.at}:${index}`} className="text-fg">
                {change.verb} by {actorLabel(change.actor)}
                {at && <span className="text-fg-muted"> · {at}</span>}
              </li>
            );
          })}
        </ol>
      )}
      <p className="text-xs text-fg-muted">
        {attribution.storedNamesUnavailable
          ? "Names are shown as they are now."
          : "Names and roles are as they were at the time. Older entries show them as they are now."}
      </p>
    </section>
  );
}
