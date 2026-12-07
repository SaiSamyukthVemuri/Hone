import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { SettingsViewHeading } from "@/components/settings/view-heading";
import { createClient } from "@/lib/supabase/server";
import {
  computeEffectiveWeek,
  loadScopedAvailability,
  studioWideDefaults,
} from "@/lib/booking/practitioner-availability";
import {
  getPractitionerDirectory,
  getScopedRecurringBreakRulesSafe,
} from "@/lib/booking/scoped-unavailability";
import { addDays, resolveTimeFormat, todayInTz } from "@/lib/booking/tz";
import { PractitionerWeekEditor } from "../availability/PractitionerWeekEditor";
import { RecurringBreaksSection } from "../availability/RecurringBreaksSection";
import type { ScopeDirectory } from "../availability/ScopeField";
import { StudioHours } from "./StudioHours";

export default async function MyAvailabilityPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  const heading = (
    <SettingsViewHeading title="My availability">
      Your regular hours, days off, one-off changes and repeating breaks. The
      calendar and staff booking use these hours.
    </SettingsViewHeading>
  );

  const supabase = await createClient();
  const timeFormat = resolveTimeFormat(studio);

  if (studio.practitioner_capacity_enabled !== true) {
    const studioWeek = computeEffectiveWeek(await studioWideDefaults(supabase, studio.id), null);
    return (
      <section className="flex flex-col gap-6">
        {heading}
        <p data-testid="shared-hours-notice" className="text-sm text-neutral-700 dark:text-neutral-300">
          Your studio uses one shared set of opening hours for everyone.
          {practitioner.role === "owner"
            ? " Change them under Availability."
            : " The studio owner sets them."}
        </p>
        <StudioHours week={studioWeek} timeFormat={timeFormat}>
          These shared hours apply to everyone, you included.
        </StudioHours>
      </section>
    );
  }

  const today = todayInTz(studio.timezone);
  const [{ week, overrides }, studioRows, recurringRules, dir] = await Promise.all([
    loadScopedAvailability(
      supabase,
      studio.id,
      { kind: "practitioner", practitionerId: practitioner.id },
      today,
      addDays(today, 90),
    ),
    studioWideDefaults(supabase, studio.id),
    getScopedRecurringBreakRulesSafe(supabase, studio.id, {
      mode: "practitioner",
      practitionerId: practitioner.id,
    }),
    getPractitionerDirectory(supabase, studio.id),
  ]);
  const directory: ScopeDirectory = {};
  for (const p of dir.practitionerDirectory) {
    directory[p.id] = { display_name: p.display_name, active: p.active };
  }
  const name = practitioner.display_name ?? "You";

  return (
    <section className="flex flex-col gap-10">
      {heading}
      <PractitionerWeekEditor
        practitionerId={practitioner.id}
        practitionerName={name}
        practitionerColor={practitioner.color}
        timeFormat={timeFormat}
        week={week}
        overrides={overrides}
      />
      <StudioHours week={computeEffectiveWeek(studioRows, null)} timeFormat={timeFormat}>
        Set by the studio owner. Days you have not customized use these hours.
      </StudioHours>
      <RecurringBreaksSection
        rules={recurringRules}
        timeFormat={timeFormat}
        capacityOn
        selfOnly
        viewScope={{ kind: "practitioner", practitionerId: practitioner.id }}
        selectable={[{ id: practitioner.id, display_name: name }]}
        directory={directory}
      />
    </section>
  );
}
