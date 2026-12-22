"use client";

import { useState, useTransition } from "react";
import { setPractitionerHoursEnabledAction } from "./actions";

export function PractitionerHoursSwitch({ enabled, savedHoursKept = false }: { enabled: boolean; savedHoursKept?: boolean }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [on, setOn] = useState(enabled);

  function toggle(next: boolean) {
    setError(null);
    setOn(next);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("enabled", String(next));
      const r = await setPractitionerHoursEnabledAction(fd).catch(() => ({
        ok: false as const,
        error: "Could not save this setting. Check your connection and try again.",
      }));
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
            changes. The calendar, staff booking, rescheduling and online booking
            use them. When a client doesn&rsquo;t choose a practitioner, Hone books
            someone who offers the service and is free. Bookings, blocked time and
            breaks still apply to the whole studio. Turning this off keeps saved
            hours but stops using them.
          </span>
        </span>
      </label>
      {!on && savedHoursKept && (
        <p data-testid="saved-hours-kept" className="text-sm text-neutral-500">
          Practitioners&rsquo; saved hours are kept and return when individual hours are turned on.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
    </section>
  );
}
