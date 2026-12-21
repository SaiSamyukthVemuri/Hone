import { OwnerOnlyNotice, SettingsViewHeading, STUDIO_WIDE_SCOPE } from "@/components/settings/view-heading";
import { loadStudioCountryView } from "@/lib/billing/studio-country-server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { CountryCurrencyForm } from "./CountryCurrencyForm";

export const dynamic = "force-dynamic";

export default async function CountryCurrencyPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only the studio owner can set the country and currency.</OwnerOnlyNotice>;
  }

  const view = await loadStudioCountryView(studio.id);
  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading title="Country & currency" scope={STUDIO_WIDE_SCOPE}>
        Where your studio operates, and the currency your clients pay in.
      </SettingsViewHeading>
      {view ? (
        <CountryCurrencyForm key={view.saved?.country ?? "unset"} view={view} />
      ) : (
        <p role="alert" className="rounded-lg border border-line bg-surface p-4 text-sm text-fg">
          Country and currency can&apos;t be loaded right now. Refresh the page to try again.
        </p>
      )}
    </section>
  );
}
