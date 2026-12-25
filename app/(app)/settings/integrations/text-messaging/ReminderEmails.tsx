import { PendingButton } from "@/components/pending-button";
import { stopTextingRemindersAction } from "./actions";

export function ReminderEmails() {
  return (
    <form action={stopTextingRemindersAction} data-testid="texting-reminder-emails" className="flex flex-wrap items-center justify-between gap-3 text-sm">
      <p className="text-fg-muted">We email you a reminder if this isn&apos;t finished: after 1, 3 and 7 days.</p>
      <PendingButton busyLabel="Stopping…">Stop reminder emails</PendingButton>
    </form>
  );
}
