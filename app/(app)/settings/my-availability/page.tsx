import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { loadScopedAvailability } from "@/lib/booking/practitioner-availability";
import {
  getPractitionerDirectory,
  getScopedRecurringBreakRulesSafe,
} from "@/lib/booking/scoped-unavailability";
import { addDays, resolveTimeFormat, todayInTz } from "@/lib/booking/tz";
import { practitionerHoursOn } from "@/lib/booking/practitioner-hours";
import { PractitionerWeekEditor } from "../availability/PractitionerWeekEditor";
import { RecurringBreaksSection } from "../availability/RecurringBreaksSection";
import type { ScopeDirectory } from "../availability/ScopeField";

// HON-48: "My availability". Every practitioner (and the owner, for their own
// schedule) edits their OWN regular hours, days off, one-off changes and
// repeating breaks here. It reuses the owner's per-practitioner editors with
// the scope fixed to the signed-in practitioner: the scope comes from the
// session, never from the URL or the form, and the server actions and the 0414
// database commands refuse any other target.
//
// Per-practitioner hours exist only while the studio's per-practitioner
// scheduling is on. Otherwise the studio has one shared set of hours, set by
// the owner, and this page says so instead of offering an editor whose saves
// the booking engine would ignore.
export default async function MyAvailabilityPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  const heading = (
    <div>
      <h2 tabIndex={-1} data-settings-heading className="text-xl font-medium outline-none">
        My availability
      </h2>
      <p className="mt-1 text-sm text-neutral-500">
        Your regular hours, days off, one-off changes and repeating breaks. Calendar
        Day, staff booking and online booking all use these hours.
      </p>
    </div>
  );

  // 0417: hours apply with capacity mode OR the owner's practitioner-hours
  // switch. Repeating breaks are per-practitioner only in capacity mode.
  const capacityOn = studio.practitioner_capacity_enabled === true;
  if (!practitionerHoursOn(studio)) {
    return (
      <section className="flex flex-col gap-6">
        {heading}
        <p data-testid="shared-hours-notice" className="text-sm text-neutral-700 dark:text-neutral-300">
          Your studio uses one shared set of opening hours for everyone.
          {practitioner.role === "owner"
            ? " Change them under Availability, where you can also turn on individual practitioner hours."
            : " The studio owner sets them."}
        </p>
      </section>
    );
  }

  const supabase = await createClient();
  const today = todayInTz(studio.timezone);
  const [{ week, overrides }, recurringRules, dir] = await Promise.all([
    loadScopedAvailability(
      supabase,
      studio.id,
      { kind: "practitioner", practitionerId: practitioner.id },
      today,
      addDays(today, 90),
    ),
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
        timeFormat={resolveTimeFormat(studio)}
        week={week}
        overrides={overrides}
      />
      {capacityOn ? (
      <RecurringBreaksSection
        rules={recurringRules}
        timeFormat={resolveTimeFormat(studio)}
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
