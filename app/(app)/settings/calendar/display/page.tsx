import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { resolveTimeFormat } from "@/lib/booking/tz";
import {
  OwnerOnlyNotice,
  SettingsViewHeading,
  STUDIO_WIDE_SCOPE,
} from "@/components/settings/view-heading";
import { StudioDisplayPreferencesForm } from "../StudioDisplayPreferencesForm";

export default async function CalendarDisplayPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can change calendar display preferences.</OwnerOnlyNotice>;
  }

  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading
        title="Display preferences"
        scope={STUDIO_WIDE_SCOPE}
      >
        How your team sees times and birthday reminders. Only a studio owner can
        change these.
      </SettingsViewHeading>
      <StudioDisplayPreferencesForm
        initialBirthdayColor={studio.birthday_reminder_color}
        initialTimeFormat={resolveTimeFormat(studio)}
      />
    </section>
  );
}
