"use client";

import { useState, useTransition } from "react";
import { setPractitionerHoursEnabledAction } from "./actions";

// HON-48 slice 1b (0417): the owner's switch for individual practitioner hours
// without capacity mode. Shown only while capacity mode is off.
export function PractitionerHoursSwitch({ enabled }: { enabled: boolean }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // Shown at once; put back if the save is refused.
  const [on, setOn] = useState(enabled);

  function toggle(next: boolean) {
    setError(null);
    setOn(next);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("enabled", String(next));
      const r = await setPractitionerHoursEnabledAction(fd);
      if (!r.ok) {
        setOn(!next);
        setError(r.error);
      }
    });
  }

  return (
    <section
      data-testid="practitioner-hours-switch"
      className="flex flex-col gap-2 rounded-md border border-neutral-200 p-4 dark:border-neutral-800"
    >
      <label className="flex items-start gap-3">
        <input
          type="checkbox"
          checked={on}
          disabled={pending}
          onChange={(e) => toggle(e.target.checked)}
          className="mt-1"
          aria-describedby="practitioner-hours-help"
        />
        <span className="flex flex-col gap-1">
          <span className="font-medium">Individual practitioner hours</span>
          <span id="practitioner-hours-help" className="text-sm text-neutral-500">
            Each practitioner can set their own weekly hours, days off and one-off
            changes. The calendar, staff booking and rescheduling use them; online
            booking keeps the studio&rsquo;s hours. Bookings, blocked time and breaks
            still apply to the whole studio. Turning this off keeps saved hours but
            stops using them.
          </span>
        </span>
      </label>
      {error && (
        <p role="status" className="text-sm text-red-600">
          {error}
        </p>
      )}
    </section>
  );
}
