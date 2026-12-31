"use client";

import { useState, type ReactNode } from "react";
import { OnlyOnceStarted } from "@/components/forms/only-once-started";
import { SuccessCheck } from "@/components/ui/success-check";
import { SwitchRow } from "@/components/ui/switch";
import { actionFailureMessage } from "@/lib/actions/action-result";
import type { Choices, Reminder } from "@/lib/portal/reminder-preferences";
import { saveReminderChoice } from "./notification-actions";
import styles from "./portal-home.module.css";

type Status = { key: Reminder; checked: boolean } & (
  | { phase: "saving" } | { phase: "saved" } | { phase: "failed"; problem: string }
);

export function PortalNotificationsForm({ clientId, choices, offered, smsNotice, renewal }: {
  clientId: string; choices: Choices; offered: Choices; smsNotice: string; renewal?: ReactNode;
}) {
  const [status, setStatus] = useState<Status | null>(null);
  const saving = status?.phase === "saving";
  async function change(key: Reminder, checked: boolean) {
    setStatus({ key, checked, phase: "saving" });
    try {
      const result = await saveReminderChoice(clientId, key, checked);
      setStatus(result.ok ? { key, checked, phase: "saved" }
        : { key, checked, phase: "failed", problem: `Your change wasn’t saved. ${result.error}` });
    } catch (error) {
      setStatus({ key, checked, phase: "failed", problem: actionFailureMessage(error) });
    }
  }
  function option(key: Reminder, label: string, note: string) {
    if (!offered[key]) return null;
    const own = status?.key === key ? status : null;
    return (
      <div data-reminder={key} className="border-t border-[#e8e5de] py-3">
        <SwitchRow autoComplete="off" label={label} description={note} pending={own?.phase === "saving"} disabled={saving && !own}
          checked={own && own.phase !== "failed" ? own.checked : choices[key]}
          onChange={(event) => void change(key, event.currentTarget.checked)} />
        <p role="status" className="flex min-h-5 items-center gap-1.5 text-sm text-[#605e57]">
          {own?.phase === "saving" ? "Saving…" : own?.phase === "saved" ? <><SuccessCheck size="sm" className="text-success-fg" />Saved</> : null}
        </p>
        {own?.phase === "failed" && (
          <div role="alert" className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[#883925]">
            <span>{own.problem}</span>
            <button type="button" className="min-h-11 font-medium underline underline-offset-4"
              onClick={() => void change(key, own.checked)}>Try again</button>
          </div>
        )}
      </div>
    );
  }
  return (
    <OnlyOnceStarted>
    <div className={styles.stack}>
      <p className="rounded-xl bg-[#f3f1e9] px-5 py-4 text-sm">
        Choose your appointment reminders. Each change saves on its own.
      </p>
      <section className={styles.paper}>
        <h2>Appointments</h2>
        <p className="mb-4 text-sm text-[#605e57]">Booking confirmations, changes and cancellations are separate from reminders.</p>
        {option("email_24h", "Email reminder · 24 hours before", "Receive a reminder the day before your visit.")}
        {option("email_2h", "Email reminder · 2 hours before", "Receive a reminder closer to your visit.")}
        {!offered.email_24h && !offered.email_2h && <p>This studio does not currently offer email reminders.</p>}
      </section>
      {offered.email_rebooking && (
        <section className={styles.paper}>
          <h2>Rebooking</h2>
          {option("email_rebooking", "Email when it’s time to rebook", "A reminder to book your next visit if you haven’t yet.")}
        </section>
      )}
      {renewal}
      <section className={styles.paper}>
        <h2>Text reminders</h2>
        {smsNotice ? <p className="text-sm text-[#605e57]">{smsNotice}</p> : (
          <>
            {option("sms_24h", "SMS reminder · 24 hours before", "Receive a text the day before your visit.")}
            {option("sms_2h", "SMS reminder · 2 hours before", "Receive a text closer to your visit.")}
            <p className="text-sm text-[#605e57]">Text STOP to opt out. Message and data rates may apply. Quiet hours can change when a text arrives.</p>
          </>
        )}
      </section>
    </div>
    </OnlyOnceStarted>
  );
}
