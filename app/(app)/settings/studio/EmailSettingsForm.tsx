"use client";

import { NotificationSwitches, type NotificationChoice } from "@/components/settings/notification-switches";
import type { Studio } from "@/lib/types/database";
import { setStudioEmailSettingsAction } from "./actions";

type Key = keyof Pick<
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

const TOGGLES: ReadonlyArray<NotificationChoice<Key>> = [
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

function choicesFor(noShowEmailAvailable: boolean): ReadonlyArray<NotificationChoice<Key>> {
  if (noShowEmailAvailable) return TOGGLES;
  return TOGGLES.map((t) => (t.key === "send_no_show_followup" ? { ...t, helper: NO_SHOW_EMAIL_UNAVAILABLE, forceOff: true } : t));
}

type Props = { noShowEmailAvailable?: boolean; initial: Pick<Studio, Key> };

export function EmailSettingsForm({ initial, noShowEmailAvailable = false }: Props) {
  return (
    <section className="flex flex-col gap-4">
      <div>
        <p className="text-sm text-neutral-500">
          All emails are sent from hello@hone.care and appear as your studio.
          Clients can cancel or reschedule from these emails unless you turn that off under Client self-service.
        </p>
      </div>
      <NotificationSwitches
        initial={{ ...initial, send_intake_reminders: initial.send_intake_reminders ?? true }}
        choices={choicesFor(noShowEmailAvailable)}
        saveAction={setStudioEmailSettingsAction}
        savedLabel="Email settings saved."
      />
    </section>
  );
}
