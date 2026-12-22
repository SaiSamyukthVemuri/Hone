"use client";

import { useState, useTransition } from "react";

import { FOCUS_RING } from "@/components/ui/control-base";
import { setWaitlistClientEmailAction } from "@/app/(app)/settings/waitlist/client-emails-actions";

type Key = "send_waitlist_invitation_reminder_email" | "send_waitlist_withdrawn_email";

const ROWS: ReadonlyArray<{ key: Key; title: string; body: string }> = [
  {
    key: "send_waitlist_invitation_reminder_email",
    title: "Invitation reminder",
    body: "Email an invited person once, about a day before their invitation expires, if they haven't booked or declined.",
  },
  {
    key: "send_waitlist_withdrawn_email",
    title: "Withdrawn or removed",
    body: "Email a person when you withdraw their invitation or take them off the waitlist. Nothing is sent to someone who already booked or asked to leave.",
  },
];

function Toggle({ k, title, body, initial, active }: { k: Key; title: string; body: string; initial: boolean; active: boolean }) {
  const [on, setOn] = useState(initial);
  const [pending, startTransition] = useTransition();
  const [hint, setHint] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function toggle() {
    const next = !on;
    const previous = on;
    setOn(next);
    setError(null);
    setHint(null);
    const fd = new FormData();
    fd.set("key", k);
    fd.set("value", next ? "true" : "false");
    startTransition(async () => {
      const res = await setWaitlistClientEmailAction(fd);
      if (!res.ok) {
        setError(res.error);
        setOn(previous);
        return;
      }
      setHint("Saved");
      window.setTimeout(() => setHint(null), 1500);
    });
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium">{title}</h3>
          <p className="mt-1 text-xs text-neutral-500">{body}</p>
        </div>
        <button
          type="button"
          onClick={toggle}
          disabled={pending}
          aria-pressed={on}
          aria-label={title}
          data-testid={`waitlist-client-email-${k}`}
          className={`relative h-6 w-11 shrink-0 rounded-full transition before:absolute before:-inset-x-1 before:-inset-y-2.5 before:content-[''] disabled:opacity-50 ${FOCUS_RING} ${
            on ? "bg-neutral-900 dark:bg-white" : "bg-neutral-300 dark:bg-neutral-700"
          }`}
        >
          <span
            className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all dark:bg-neutral-950 ${
              on ? "left-[1.375rem]" : "left-0.5"
            }`}
          />
        </button>
      </div>
      <div className="flex items-center gap-3 text-xs">
        {on && !active && <span className="text-neutral-500">Saved. Not sent until Hone turns these emails on.</span>}
        {hint && <span role="status" className="text-green-600 dark:text-green-400">{hint}</span>}
        {error && <span role="alert" className="text-red-700">{error}</span>}
      </div>
    </div>
  );
}

export function WaitlistClientEmailsSetting({
  reminder,
  withdrawn,
  active,
}: {
  reminder: boolean;
  withdrawn: boolean;
  active: boolean;
}) {
  return (
    <section
      aria-labelledby="waitlist-client-emails"
      data-testid="waitlist-client-emails"
      className="flex flex-col gap-3 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="waitlist-client-emails" className="text-sm font-medium">Waitlist emails</h2>
        {!active && (
          <span data-testid="waitlist-client-emails-inactive" className="rounded-full bg-neutral-100 px-2 py-0.5 text-xs text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">
            Not active yet
          </span>
        )}
      </div>
      {ROWS.map((r) => (
        <Toggle key={r.key} k={r.key} title={r.title} body={r.body} initial={r.key === "send_waitlist_invitation_reminder_email" ? reminder : withdrawn} active={active} />
      ))}
    </section>
  );
}
