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
import { practitionerHoursOn, savedPersonalHoursExist } from "@/lib/booking/practitioner-hours";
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

  const capacityOn = studio.practitioner_capacity_enabled === true;
  const supabase = await createClient();
  const timeFormat = resolveTimeFormat(studio);

  if (!practitionerHoursOn(studio)) {
    const [studioRows, savedKept] = await Promise.all([
      studioWideDefaults(supabase, studio.id),
      savedPersonalHoursExist(supabase, studio.id, practitioner.id, todayInTz(studio.timezone)),
    ]);
    const studioWeek = computeEffectiveWeek(studioRows, null);
    return (
      <section className="flex flex-col gap-6">
        {heading}
        <p data-testid="shared-hours-notice" className="text-sm text-neutral-700 dark:text-neutral-300">
          Your studio uses one shared set of opening hours for everyone.
          {practitioner.role === "owner"
            ? " Change them under Availability, where you can also turn on individual practitioner hours."
            : " The studio owner sets them."}
        </p>
        <StudioHours week={studioWeek} timeFormat={timeFormat}>
          These shared hours apply to everyone, you included.
        </StudioHours>
        {savedKept && (
          <p data-testid="saved-hours-kept" className="text-sm text-neutral-500">
            Your saved hours are kept and return when individual hours are turned on.
          </p>
        )}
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
      {capacityOn ? (
      <RecurringBreaksSection
        rules={recurringRules}
        timeFormat={timeFormat}
        capacityOn
        selfOnly
        viewScope={{ kind: "practitioner", practitionerId: practitioner.id }}
        selectable={[{ id: practitioner.id, display_name: name }]}
        directory={directory}
      />
      ) : (
        <p data-testid="hours-only-blocks-note" className="text-sm text-neutral-500">
          Repeating breaks and blocked time are set for the whole studio by the owner.
        </p>
      )}
    </section>
  );
}
