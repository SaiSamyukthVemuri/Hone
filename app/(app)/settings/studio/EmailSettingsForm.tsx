"use client";

import { useState, useTransition } from "react";
import type { Studio } from "@/lib/types/database";
import { setStudioEmailSettingsAction } from "./actions";

type Toggle = {
  key: keyof Pick<
    Studio,
    | "send_confirmation_emails"
    | "notify_practitioner_on_new_booking"
    | "send_24h_reminders"
    | "send_2h_reminders"
    | "send_intake_reminders"
    | "auto_mark_no_shows"
    | "send_no_show_followup"
    | "show_treatment_time_to_clients"
  >;
  label: string;
  helper?: string;
  forceOff?: boolean;
  forceOffReason?: string;
};

const TOGGLES: ReadonlyArray<Toggle> = [
  {
    key: "send_confirmation_emails",
    label: "Send confirmation emails when appointments are booked",
  },
  {
    key: "notify_practitioner_on_new_booking",
    label: "Email me when a new booking is created",
    helper:
      "Send the studio owner a notification when a client books online. Client confirmation emails are separate and stay unchanged.",
  },
  { key: "send_24h_reminders", label: "Send 24-hour reminders" },
  { key: "send_2h_reminders", label: "Send 2-hour reminders" },
  {
    key: "send_intake_reminders",
    label: "Send intake form reminders",
    helper:
      "Reminds clients who have not finished their intake form, about 24 hours and again about 2 hours before their appointment. It rides along with the reminders above when those are on, and sends on its own when they are off. Clients who have already submitted are never reminded.",
  },
  {
    key: "auto_mark_no_shows",
    label: "Automatically mark no-shows",
    helper:
      "Disabled while no-show lifecycle is being hardened. Use the Mark no-show button on the appointment after the end time instead.",
    forceOff: true,
    forceOffReason:
      "Disabled while no-show lifecycle is being hardened. Use the Mark no-show button on the appointment after the end time instead.",
  },
  {
    key: "send_no_show_followup",
    label: "Email clients who miss an appointment",
    helper:
      "Sends one email when you mark an appointment as a no-show. Undoing the mark never sends another.",
  },
  {
    key: "show_treatment_time_to_clients",
    label: "Show treatment time to clients in emails",
    helper:
      "When on, confirmation and reminder emails include the client's total treatment time so far and the session number. Useful for transparency; some practitioners prefer keeping this internal.",
  },
];

const NO_SHOW_EMAIL_UNAVAILABLE =
  "Not available yet. Hone will let you know when missed-appointment emails can be switched on.";

function togglesFor(noShowEmailAvailable: boolean): ReadonlyArray<Toggle> {
  if (noShowEmailAvailable) return TOGGLES;
  return TOGGLES.map((t) =>
    t.key === "send_no_show_followup"
      ? { ...t, helper: NO_SHOW_EMAIL_UNAVAILABLE, forceOff: true, forceOffReason: NO_SHOW_EMAIL_UNAVAILABLE }
      : t,
  );
}

type Props = {
  noShowEmailAvailable?: boolean;
  initial: Pick<
    Studio,
    | "send_confirmation_emails"
    | "notify_practitioner_on_new_booking"
    | "send_24h_reminders"
    | "send_2h_reminders"
    | "send_intake_reminders"
    | "auto_mark_no_shows"
    | "send_no_show_followup"
    | "show_treatment_time_to_clients"
  >;
};

export function EmailSettingsForm({ initial, noShowEmailAvailable = false }: Props) {
  const toggles = togglesFor(noShowEmailAvailable);
  const [state, setState] = useState(initial);
  const [pending, startTransition] = useTransition();
  const [hint, setHint] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function toggle(t: Toggle) {
    if (t.forceOff) {
      setError(null);
      setHint(t.forceOffReason ?? "This setting is currently disabled.");
      window.setTimeout(() => setHint(null), 2500);
      return;
    }
    const key = t.key;
    const next = { ...state, [key]: !state[key] };
    setState(next);
    setError(null);
    setHint(null);
    const fd = new FormData();
    for (const [k, v] of Object.entries(next)) {
      const matchingToggle = toggles.find((tt) => tt.key === k);
      if (matchingToggle?.forceOff) {
        fd.set(k, "false");
      } else {
        fd.set(k, v ? "true" : "false");
      }
    }
    startTransition(async () => {
      const res = await setStudioEmailSettingsAction(fd);
      if (!res.ok) {
        setError(res.error);
        setState(initial);
        return;
      }
      setHint("Email settings saved.");
      window.setTimeout(() => setHint(null), 1500);
    });
  }

  return (
    <section className="flex flex-col gap-4">
      <div>
        <p className="text-sm text-neutral-500">
          All emails are sent from hello@hone.care and appear as your studio.
          Clients can cancel or reschedule from these emails unless you turn that off under Client self-service.
        </p>
      </div>
      <ul className="flex flex-col divide-y divide-neutral-200 overflow-hidden rounded-lg border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
        {toggles.map((t) => {
          const isForceOff = t.forceOff === true;
          const displayOn = isForceOff ? false : state[t.key];
          return (
            <li key={t.key} className="flex items-start justify-between gap-4 p-4">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{t.label}</p>
                {t.helper && (
                  <p className="mt-1 text-xs text-neutral-500">{t.helper}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => toggle(t)}
                disabled={pending || isForceOff}
                aria-label={t.label}
                aria-pressed={displayOn}
                aria-disabled={isForceOff}
                title={isForceOff ? t.forceOffReason : undefined}
                className={`relative h-6 w-11 shrink-0 rounded-full transition disabled:opacity-50 ${
                  displayOn ? "bg-neutral-900 dark:bg-white" : "bg-neutral-300 dark:bg-neutral-700"
                }`}
              >
                <span
                  className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all dark:bg-neutral-950 ${
                    displayOn ? "left-[1.375rem]" : "left-0.5"
                  }`}
                />
              </button>
            </li>
          );
        })}
      </ul>
      <div className="flex items-center gap-3 text-xs">
        {hint && (
          <span className="text-green-600 dark:text-green-400">{hint}</span>
        )}
        {error && <span className="text-red-700">{error}</span>}
      </div>
    </section>
  );
}
