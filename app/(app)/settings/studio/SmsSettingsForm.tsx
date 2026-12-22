"use client";

import { useId, useState, useTransition } from "react";
import { PendingLink } from "@/components/pending-link";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import type { TextMessageLine } from "@/lib/sms/texting-overview";
import type { Studio } from "@/lib/types/database";
import { setStudioSmsSettingsAction } from "./sms-settings-actions";

type Key = keyof Pick<
  Studio,
  "send_confirmation_sms" | "send_24h_sms_reminders" | "send_2h_sms_reminders"
>;

const TOGGLES: ReadonlyArray<{ key: Key; id: TextMessageLine["id"]; label: string }> = [
  { key: "send_confirmation_sms", id: "confirmation", label: "Text a confirmation when an appointment is booked" },
  { key: "send_24h_sms_reminders", id: "reminder_24h", label: "Send 24-hour text reminders" },
  { key: "send_2h_sms_reminders", id: "reminder_2h", label: "Send 2-hour text reminders" },
];

type Props = { initial: Pick<Studio, Key>; messages: ReadonlyArray<TextMessageLine> };

function Explained({ message, id }: { message: TextMessageLine | undefined; id: string }) {
  return (
    <div id={id} className="mt-1 space-y-0.5 text-sm text-fg-muted">
      {message && <p>{message.when}</p>}
      {message && <p>{message.email}</p>}
    </div>
  );
}

export function SmsSettingsForm({ initial, messages }: Props) {
  const ids = useId();
  const [state, setState] = useState(initial);
  const [pending, startTransition] = useTransition();
  const [hint, setHint] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const waitlist = messages.find((message) => message.id === "waitlist");

  function toggle(key: Key) {
    const previous = state;
    const next = { ...state, [key]: !state[key] };
    setState(next);
    setError(null);
    setHint(null);
    const fd = new FormData();
    for (const t of TOGGLES) fd.set(t.key, next[t.key] ? "true" : "false");
    startTransition(async () => {
      const res = await setStudioSmsSettingsAction(fd);
      if (!res.ok) {
        setError(res.error);
        setState(previous);
        return;
      }
      setHint("Text message settings saved.");
      window.setTimeout(() => setHint(null), 1500);
    });
  }

  return (
    <section aria-labelledby={`${ids}-title`} className="flex flex-col gap-4" data-testid="sms-settings">
      <div>
        <h3 id={`${ids}-title`} className="text-base font-semibold text-fg">What gets sent</h3>
        <p className="mt-1 text-sm text-fg-muted">
          Only clients who agreed to texts and have not opted out get them.
        </p>
      </div>
      <ul className="flex flex-col divide-y divide-line overflow-hidden rounded-lg border border-line">
        {TOGGLES.map((t) => (
          <li key={t.key} className="flex items-start justify-between gap-4 p-4">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{t.label}</p>
              <Explained message={messages.find((message) => message.id === t.id)} id={`${ids}-${t.id}`} />
            </div>
            <button
              type="button"
              onClick={() => toggle(t.key)}
              disabled={pending}
              aria-pressed={state[t.key]}
              aria-label={t.label}
              aria-describedby={`${ids}-${t.id}`}
              className={cx("-my-2 inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-2 rounded-md px-1 disabled:opacity-50", FOCUS_RING)}
            >
              <span aria-hidden="true" className="w-6 text-right text-sm text-fg-muted">{state[t.key] ? "On" : "Off"}</span>
              <span
                aria-hidden="true"
                className={cx(
                  "relative h-6 w-11 rounded-full transition",
                  state[t.key] ? "bg-neutral-900 dark:bg-white" : "bg-neutral-300 dark:bg-neutral-700",
                )}
              >
                <span
                  className={cx(
                    "absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all dark:bg-neutral-950",
                    state[t.key] ? "left-[1.375rem]" : "left-0.5",
                  )}
                />
              </span>
            </button>
          </li>
        ))}
        {waitlist && (
          <li className="flex items-start justify-between gap-4 p-4" data-text-message="waitlist">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{waitlist.label}</p>
              <Explained message={waitlist} id={`${ids}-waitlist`} />
              {waitlist.manage && (
                <PendingLink href={waitlist.manage.href} pendingLabel="Opening the waitlist…" className={cx("mt-1 inline-flex min-h-11 items-center text-sm underline underline-offset-4 pointer-fine:min-h-8", FOCUS_RING)}>
                  {waitlist.manage.label}
                </PendingLink>
              )}
            </div>
            <span className="text-sm text-fg-muted">{waitlist.textOn ? "On" : "Off"}</span>
          </li>
        )}
      </ul>
      <div className="min-h-5 text-sm">
        <p role="status" className="text-success-fg">{hint}</p>
        {error && <p role="alert" className="text-danger-fg">{error}</p>}
      </div>
    </section>
  );
}
