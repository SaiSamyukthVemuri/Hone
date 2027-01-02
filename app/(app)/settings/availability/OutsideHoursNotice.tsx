"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { cx, TEXT_LINK_FEEDBACK } from "@/components/ui/control-base";
import type { OutsideHoursCheck } from "@/lib/booking/outside-hours";

const BOX = "rounded-lg bg-warning-surface px-4 py-3 text-sm text-warning-fg";

export function OutsideHoursNotice({ check }: { check: OutsideHoursCheck | undefined }) {
  const [shown, setShown] = useState({ check, save: 0, open: false });
  const listId = useId();
  // Constraint: a screen reader announces an alert again only when its element is new, so each save gets its own key.
  if (shown.check !== check) setShown({ check, save: shown.save + 1, open: false });
  if (!check) return null;
  if (!check.checked) {
    return (
      <p key={shown.save} role="alert" data-testid="outside-hours" className={BOX}>
        Your hours are saved. We couldn&rsquo;t check for booked appointments outside them. Please look at your calendar.
      </p>
    );
  }
  const { visits } = check;
  if (visits.length === 0) return null;
  const one = visits.length === 1;
  return (
    <div key={shown.save} data-testid="outside-hours" className={BOX}>
      <p role="alert" className="font-medium">
        {one ? "1 appointment is outside your new working hours." : `${visits.length} appointments are outside your new working hours.`}
      </p>
      <p className="mt-1">Nothing has been moved or cancelled.</p>
      <Button
        type="button"
        variant="secondary"
        className="mt-3"
        aria-expanded={shown.open}
        aria-controls={listId}
        onClick={() => setShown({ ...shown, open: !shown.open })}
      >
        {one ? "Review appointment" : "Review appointments"}
      </Button>
      <ul id={listId} hidden={!shown.open} className="mt-2 max-h-80 overflow-y-auto">
        {visits.map((v) => (
          <li key={v.id}>
            <Link
              href={`/calendar/${v.id}`}
              prefetch={false}
              target="_blank"
              rel="noopener noreferrer"
              className={cx("relative inline-flex min-h-[44px] items-center underline underline-offset-2", TEXT_LINK_FEEDBACK)}
            >
              {`${v.when}, ${v.client}${v.practitioner ? ` with ${v.practitioner}` : ""}`}
              <span className="sr-only"> (opens in a new tab)</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
