import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { getSettingsNavigation } from "@/lib/settings/nav-registry";
import { buildSettingsOverview } from "@/lib/settings/overview";
import { SettingsShell } from "@/components/settings/settings-shell";

export default async function SettingsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  const role = practitioner.role === "owner" ? "owner" : "practitioner";
  const { items, reachable } = await getSettingsNavigation(role, studio);

  return (
    <SettingsShell
      sections={buildSettingsOverview(items, {
        isOwner: role === "owner",
        googleCalendarEnabled: studio.google_calendar_connection_enabled === true,
      })}
      reachable={reachable.map(({ label, href }) => ({ label, href }))}
      studioName={studio.name}
      roleLabel={role === "owner" ? "Owner" : "Practitioner"}
    >
      {children}
    </SettingsShell>
  );
}
