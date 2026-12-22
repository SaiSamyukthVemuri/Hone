import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import {
  OwnerOnlyNotice,
  SettingsViewHeading,
  STUDIO_WIDE_SCOPE,
} from "@/components/settings/view-heading";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { EmailSettingsForm } from "../EmailSettingsForm";
import { noShowEmailFlagOn } from "@/lib/email/no-show-email-flag";

export default async function StudioEmailPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return (
      <OwnerOnlyNotice>
        Only studio owners can change studio settings.
      </OwnerOnlyNotice>
    );
  }
  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading
        title="Email notifications"
        scope={STUDIO_WIDE_SCOPE}
      />
      <PendingLink href="/message-preview" pendingLabel="Loading the preview…" className={buttonClasses({ className: "w-fit" })}>
        See every message a client gets
      </PendingLink>
      <EmailSettingsForm
        noShowEmailAvailable={noShowEmailFlagOn()}
        initial={{
          send_confirmation_emails: studio.send_confirmation_emails,
          notify_practitioner_on_new_booking:
            studio.notify_practitioner_on_new_booking,
          send_24h_reminders: studio.send_24h_reminders,
          send_2h_reminders: studio.send_2h_reminders,
          send_intake_reminders: studio.send_intake_reminders ?? true,
          auto_mark_no_shows: studio.auto_mark_no_shows,
          send_no_show_followup: studio.send_no_show_followup,
          show_treatment_time_to_clients: studio.show_treatment_time_to_clients,
        }}
      />
    </section>
  );
}
