import { SettingsViewHeading } from "@/components/settings/view-heading";
import { onSyntheticKappa } from "@/lib/sms/kappa-simulation";
import { soundEventsFor } from "@/lib/sounds/registry";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { KappaEventTest } from "./KappaEventTest";
import { SoundsForm } from "./SoundsForm";

export default async function SoundsSettingsPage() {
  const { practitioner } = await requirePractitionerWithStudio();
  const owner = practitioner.role === "owner";
  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading title="Sounds" />
      <SoundsForm events={soundEventsFor(owner)} />
      {owner && onSyntheticKappa() ? <KappaEventTest events={soundEventsFor(true)} /> : null}
    </section>
  );
}
