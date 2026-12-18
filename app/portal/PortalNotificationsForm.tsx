"use client";

import { useState } from "react";
import { actionFailureMessage } from "@/lib/actions/action-result";
import type { Choices, Reminder } from "@/lib/portal/reminder-preferences";
import { saveReminderChoice } from "./notification-actions";
import styles from "./portal-home.module.css";

export function PortalNotificationsForm({ clientId, choices, offered, smsNotice }: {
  clientId: string; choices: Choices; offered: Choices; smsNotice: string;
}) {
  const [pending, setPending] = useState<{ key: Reminder; checked: boolean } | null>(null);
  const [message, setMessage] = useState("");
  async function change(key: Reminder, checked: boolean) {
    setPending({ key, checked });
    setMessage("Saving…");
    try {
      const result = await saveReminderChoice(clientId, key, checked);
      setMessage(result.ok ? "Reminder saved." : result.error);
    } catch (error) {
      setMessage(actionFailureMessage(error));
    } finally {
      setPending(null);
    }
  }
  function option(key: Reminder, label: string, note: string) {
    if (!offered[key]) return null;
    return (
      <label className="flex min-h-12 cursor-pointer items-start gap-3 border-t border-[#e8e5de] py-4">
        <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-[#141410]"
          checked={pending?.key === key ? pending.checked : choices[key]} disabled={pending !== null}
          onChange={(event) => void change(key, event.currentTarget.checked)} />
        <span><strong className="font-medium">{label}</strong>
          <span className="mt-1 block text-sm text-[#605e57]">{note}</span></span>
      </label>
    );
  }
  return (
    <div className={styles.stack}>
      <div className="rounded-xl bg-[#f3f1e9] px-5 py-4 text-sm" role="status">
        {message || "Choose your appointment reminders. Changes save automatically."}
      </div>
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
  );
}
