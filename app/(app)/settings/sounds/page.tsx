import { SettingsViewHeading } from "@/components/settings/view-heading";
import { soundEventsFor } from "@/lib/sounds/registry";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { SoundsForm } from "./SoundsForm";

export default async function SoundsSettingsPage() {
  const { practitioner } = await requirePractitionerWithStudio();
  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading title="Sounds" />
      <SoundsForm events={soundEventsFor(practitioner.role === "owner")} />
    </section>
  );
}
