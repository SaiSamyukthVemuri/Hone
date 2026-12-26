"use client";

import { NotificationSwitches, type NotificationChoice } from "@/components/settings/notification-switches";
import type { Studio } from "@/lib/types/database";
import { setStudioSmsSettingsAction } from "./sms-settings-actions";

type Key = keyof Pick<
  Studio,
  "send_confirmation_sms" | "send_24h_sms_reminders" | "send_2h_sms_reminders"
>;

const TOGGLES: ReadonlyArray<NotificationChoice<Key>> = [
  { key: "send_confirmation_sms", label: "Text a confirmation when an appointment is booked" },
  { key: "send_24h_sms_reminders", label: "Send 24-hour text reminders" },
  { key: "send_2h_sms_reminders", label: "Send 2-hour text reminders" },
];

type Props = { initial: Pick<Studio, Key> };

export function SmsSettingsForm({ initial }: Props) {
  return (
    <section className="flex flex-col gap-4" data-testid="sms-settings">
      <div>
        <p className="text-sm text-neutral-500">
          Texts go only to clients who have agreed to receive them and have not
          opted out. A client without a phone number or without that agreement
          gets no text, whatever is switched on here. Email notifications are on
          their own page.
        </p>
      </div>
      <NotificationSwitches
        initial={initial}
        choices={TOGGLES}
        saveAction={setStudioSmsSettingsAction}
        savedLabel="Text message settings saved."
      />
    </section>
  );
}
