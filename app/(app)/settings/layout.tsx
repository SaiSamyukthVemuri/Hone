import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { getSettingsNavigation } from "@/lib/settings/nav-registry";
import { buildSettingsOverview } from "@/lib/settings/overview";
import { getOnboardingRow } from "@/lib/onboarding/state";
import { SettingsShell } from "@/components/settings/settings-shell";
import { SetupReturnBar } from "@/components/onboarding/setup-return-bar";

export default async function SettingsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  const role = practitioner.role === "owner" ? "owner" : "practitioner";
  const hasSetup = role === "owner" && studio.onboarding_v2_enabled === true;
  const [{ items, reachable }, setup] = await Promise.all([
    getSettingsNavigation(role, studio),
    hasSetup ? getOnboardingRow(studio.id) : null,
  ]);

  return (
    <SettingsShell
      showSetupReturn={hasSetup && !setup?.completed_at}
      sections={buildSettingsOverview(items, {
        isOwner: role === "owner",
        googleCalendarEnabled: studio.google_calendar_connection_enabled === true,
      })}
      reachable={reachable.map(({ label, href }) => ({ label, href }))}
      studioName={studio.name}
      roleLabel={role === "owner" ? "Owner" : "Practitioner"}
    >
      {role === "owner" && <SetupReturnBar />}
      {children}
    </SettingsShell>
  );
}
