"use client";

import { setWaitlistTextsAction } from "@/app/(app)/settings/waitlist/texts-actions";
import { NotificationSwitches } from "@/components/settings/notification-switches";

export function WaitlistTextsSetting({ initial }: { initial: boolean }) {
  return (
    <section className="flex flex-col gap-2">
      <NotificationSwitches
        initial={{ send_waitlist_invitation_sms: initial }}
        choices={[{
          key: "send_waitlist_invitation_sms",
          label: <span id="waitlist-texts" role="heading" aria-level={2}>Waitlist texts</span>,
          helper: "Allow Hone to text people on your waitlist when you invite them, and to confirm they joined. Only people who agreed to texts are ever texted, and only from your approved studio number. Turning this on does not send anything by itself. Email invitations are separate and unchanged.",
        }]}
        saveAction={setWaitlistTextsAction}
        savedLabel="Waitlist text settings saved."
      />
    </section>
  );
}
