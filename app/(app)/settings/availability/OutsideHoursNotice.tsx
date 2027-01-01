import { PendingLink } from "@/components/pending-link";
import { cx, TEXT_LINK_FEEDBACK } from "@/components/ui/control-base";
import type { OutsideHoursCheck } from "@/lib/booking/outside-hours";

const BOX = "rounded-lg bg-warning-surface px-4 py-3 text-sm text-warning-fg";

export function OutsideHoursNotice({ check }: { check: OutsideHoursCheck | undefined }) {
  if (!check) return null;
  if (!check.checked) {
    return (
      <p role="alert" data-testid="outside-hours" className={BOX}>
        Your hours are saved. We couldn&rsquo;t check for booked appointments outside them. Please look at your calendar.
      </p>
    );
  }
  const { visits } = check;
  if (visits.length === 0) return null;
  const one = visits.length === 1;
  return (
    <div data-testid="outside-hours" className={BOX}>
      <p role="alert" className="font-medium">
        {one ? "1 booked appointment is outside working hours." : `${visits.length} booked appointments are outside working hours.`}
      </p>
      <p className="mt-1">
        {one
          ? "It is still booked. Nothing was moved or cancelled. Open it if you want to move it, or leave it as it is."
          : "They are still booked. Nothing was moved or cancelled. Open any you want to move, or leave them as they are."}
      </p>
      <ul className="mt-2 max-h-80 overflow-y-auto">
        {visits.map((v) => (
          <li key={v.id}>
            <PendingLink
              href={`/calendar/${v.id}`}
              pendingLabel="Opening appointment…"
              className={cx("relative inline-flex min-h-[44px] items-center underline underline-offset-2", TEXT_LINK_FEEDBACK)}
            >
              {`${v.when}, ${v.client}${v.practitioner ? ` with ${v.practitioner}` : ""}`}
            </PendingLink>
          </li>
        ))}
      </ul>
    </div>
  );
}
