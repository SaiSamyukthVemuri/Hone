import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { GoogleCalendarCard } from "../../profile/GoogleCalendarCard";
import { getOwnConnectionReadiness } from "@/lib/google-calendar/connection";

import {
  OwnerOnlyNotice,
  SettingsViewHeading,
  STUDIO_WIDE_SCOPE,
} from "@/components/settings/view-heading";

export default async function GoogleCalendarIntegrationPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can manage the Google Calendar connection.</OwnerOnlyNotice>;
  }

  const googleEnabled = studio.google_calendar_connection_enabled === true;
  const google = googleEnabled
    ? await getOwnConnectionReadiness(studio.id, practitioner.id)
    : { metadata: null, readiness: "disconnected" as const };

  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading title="Google Calendar" scope={STUDIO_WIDE_SCOPE}>
        Connect {studio.name} to Google Calendar. Only the studio owner can
        manage this connection.
      </SettingsViewHeading>

      <div
        role="note"
        data-testid="integrations-sync-off"
        className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
      >
        Calendar synchronization is currently off. Connecting does not create or
        change calendar events.
      </div>

      {googleEnabled ? (
        <GoogleCalendarCard
          connection={google.metadata}
          readiness={google.readiness}
          isOwner
          returnPath="/settings/integrations/google-calendar"
        />
      ) : (
        <div className="rounded-lg border border-neutral-300 p-5 dark:border-neutral-700">
          <h3 className="text-sm font-semibold">Google Calendar</h3>
          <p className="mt-1 text-sm text-neutral-500">
            The Google Calendar integration is not enabled for this studio yet.
          </p>
        </div>
      )}
    </section>
  );
}
