import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { getBlockouts } from "@/lib/booking/queries";
import {
  getActivePractitioners,
  resolveScope,
  loadScopedAvailability,
  studioWideDefaults,
  studioWideOverrides,
} from "@/lib/booking/practitioner-availability";
import {
  getScopedRecurringBreakRulesSafe,
  getScopedUpcomingTimedBlocksSafe,
  getPractitionerDirectory,
  type ScopeLoad,
  type PractitionerDirectory,
} from "@/lib/booking/scoped-unavailability";
import { addDays, todayInTz, resolveTimeFormat } from "@/lib/booking/tz";
import { AvailabilityClient } from "./AvailabilityClient";
import { RecurringBreaksSection } from "./RecurringBreaksSection";
import { TimedBlocksSection } from "./TimedBlocksSection";
import { ScopeSelector } from "./ScopeSelector";
import { PractitionerWeekEditor } from "./PractitionerWeekEditor";
import type {
  ScopeDirectory,
  ScopeSelectable,
  ViewScope,
} from "./ScopeField";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { OwnerOnlyNotice } from "@/components/settings/view-heading";
import { practitionerHoursOn, savedPersonalHoursExist } from "@/lib/booking/practitioner-hours";
import { PractitionerHoursSwitch } from "./PractitionerHoursSwitch";

function toScopeProps(dir: PractitionerDirectory): {
  selectable: ScopeSelectable[];
  directory: ScopeDirectory;
} {
  const directory: ScopeDirectory = {};
  for (const p of dir.practitionerDirectory) {
    directory[p.id] = { display_name: p.display_name, active: p.active };
  }
  return {
    selectable: dir.selectablePractitioners.map((p) => ({
      id: p.id,
      display_name: p.display_name,
    })),
    directory,
  };
}

const Header = () => (
  <div>
    <h2 tabIndex={-1} data-settings-heading className="text-xl font-medium outline-none">Availability</h2>
    <p className="mt-1 text-sm text-neutral-500">
      Everything that decides when clients can book, in one place:
    </p>
    <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-neutral-500">
      <li>
        <span className="font-medium text-neutral-700 dark:text-neutral-300">
          Weekly opening hours
        </span>{" "}
        and one-off date overrides.
      </li>
      <li>
        <span className="font-medium text-neutral-700 dark:text-neutral-300">
          Whole-day blocked dates
        </span>{" "}
        vacations and full days off (date ranges).
      </li>
      <li>
        <span className="font-medium text-neutral-700 dark:text-neutral-300">
          Repeating breaks
        </span>{" "}
        a regular daily lunch, dinner, or admin window.
      </li>
      <li>
        <span className="font-medium text-neutral-700 dark:text-neutral-300">
          One-off timed blocks
        </span>{" "}
        a single appointment, meeting, or part-day interruption.
      </li>
    </ul>
    <p className="mt-2 text-sm text-neutral-500">
      All of these make time unavailable for public booking; labels and notes
      stay private to your studio.
    </p>
  </div>
);

export default async function AvailabilitySettingsPage({
  searchParams,
}: {
  searchParams?: Promise<{ practitioner?: string }>;
}) {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can change availability.</OwnerOnlyNotice>;
  }

  const today = todayInTz(studio.timezone);
  const ninetyDaysOut = addDays(today, 90);
  const nowIso = new Date().toISOString();
  const capacityOn = studio.practitioner_capacity_enabled === true;
  const hoursOn = practitionerHoursOn(studio);
  const hoursSwitch = capacityOn ? null : <PractitionerHoursSwitch enabled={hoursOn} />;

  if (!hoursOn) {
    const supabase = await createClient();
    const legacyScope: ScopeLoad = { mode: "legacy" };
    const [defaults, overrides, blockouts, recurringRules, timedBlocks, savedKept] =
      await Promise.all([
        studioWideDefaults(supabase, studio.id),
        studioWideOverrides(supabase, studio.id, today, ninetyDaysOut),
        getBlockouts(studio.id),
        getScopedRecurringBreakRulesSafe(supabase, studio.id, legacyScope),
        getScopedUpcomingTimedBlocksSafe(supabase, studio.id, nowIso, legacyScope),
        savedPersonalHoursExist(supabase, studio.id, null, today),
      ]);
    return (
      <section className="flex flex-col gap-10">
        <Header />
        {}
        <PractitionerHoursSwitch enabled={false} savedHoursKept={savedKept} />
        <AvailabilityClient
          studioSlug={studio.slug}
          appOrigin={getRequiredAppOrigin()}
          defaults={defaults}
          overrides={overrides}
          blockouts={blockouts}
        />
        <RecurringBreaksSection
          rules={recurringRules}
          timeFormat={resolveTimeFormat(studio)}
        />
        <TimedBlocksSection
          studioTimezone={studio.timezone}
          timeFormat={resolveTimeFormat(studio)}
          todayLocal={today}
          blocks={timedBlocks}
        />
      </section>
    );
  }

  const supabase = await createClient();
  const sp = searchParams ? await searchParams : {};
  const practitioners = await getActivePractitioners(supabase, studio.id);
  const scope = resolveScope(sp.practitioner ?? null, practitioners);

  const scopeSelector = (
    <ScopeSelector
      practitioners={practitioners}
      selected={scope.kind === "practitioner" ? scope.practitionerId : null}
    />
  );

  if (scope.kind === "studio") {
    const studioScopeLoad: ScopeLoad = capacityOn ? { mode: "studio-default" } : { mode: "legacy" };
    const [defaults, overrides, blockouts, recurringRules, timedBlocks, dir] =
      await Promise.all([
        studioWideDefaults(supabase, studio.id),
        studioWideOverrides(supabase, studio.id, today, ninetyDaysOut),
        getBlockouts(studio.id),
        getScopedRecurringBreakRulesSafe(supabase, studio.id, studioScopeLoad),
        getScopedUpcomingTimedBlocksSafe(supabase, studio.id, nowIso, studioScopeLoad),
        getPractitionerDirectory(supabase, studio.id),
      ]);
    const scopeProps = toScopeProps(dir);
    const viewScope: ViewScope = { kind: "studio" };
    return (
      <section className="flex flex-col gap-10">
        <Header />
        {hoursSwitch}
        {scopeSelector}
        <AvailabilityClient
          studioSlug={studio.slug}
          appOrigin={getRequiredAppOrigin()}
          defaults={defaults}
          overrides={overrides}
          blockouts={blockouts}
        />
        <RecurringBreaksSection
          rules={recurringRules}
          timeFormat={resolveTimeFormat(studio)}
          capacityOn={capacityOn}
          viewScope={viewScope}
          selectable={scopeProps.selectable}
          directory={scopeProps.directory}
        />
        <TimedBlocksSection
          studioTimezone={studio.timezone}
          timeFormat={resolveTimeFormat(studio)}
          todayLocal={today}
          blocks={timedBlocks}
          capacityOn={capacityOn}
          viewScope={viewScope}
          selectable={scopeProps.selectable}
          directory={scopeProps.directory}
        />
      </section>
    );
  }

  const practitionerScopeLoad: ScopeLoad = {
    mode: "practitioner",
    practitionerId: scope.practitionerId,
  };
  const [{ week, overrides }, recurringRules, timedBlocks, dir] =
    await Promise.all([
      loadScopedAvailability(supabase, studio.id, scope, today, ninetyDaysOut),
      getScopedRecurringBreakRulesSafe(supabase, studio.id, practitionerScopeLoad),
      getScopedUpcomingTimedBlocksSafe(supabase, studio.id, nowIso, practitionerScopeLoad),
      getPractitionerDirectory(supabase, studio.id),
    ]);
  const current = practitioners.find((p) => p.id === scope.practitionerId)!;
  const scopeProps = toScopeProps(dir);
  const viewScope: ViewScope = {
    kind: "practitioner",
    practitionerId: current.id,
  };
  const weekEditor = (
    <PractitionerWeekEditor
      practitionerId={current.id}
      practitionerName={current.display_name}
      practitionerColor={current.color}
      timeFormat={resolveTimeFormat(studio)}
      week={week}
      overrides={overrides}
    />
  );
  if (!capacityOn) {
    return (
      <section className="flex flex-col gap-10">
        <Header />
        {hoursSwitch}
        {scopeSelector}
        {weekEditor}
        <p data-testid="hours-only-blocks-note" className="text-sm text-neutral-500">
          Repeating breaks and blocked time apply to the whole studio. Manage them under Studio default.
        </p>
      </section>
    );
  }
  return (
    <section className="flex flex-col gap-10">
      <Header />
      {scopeSelector}
      {weekEditor}
      <RecurringBreaksSection
        rules={recurringRules}
        timeFormat={resolveTimeFormat(studio)}
        capacityOn
        viewScope={viewScope}
        selectable={scopeProps.selectable}
        directory={scopeProps.directory}
      />
      <TimedBlocksSection
        studioTimezone={studio.timezone}
        timeFormat={resolveTimeFormat(studio)}
        todayLocal={today}
        blocks={timedBlocks}
        capacityOn
        viewScope={viewScope}
        selectable={scopeProps.selectable}
        directory={scopeProps.directory}
      />
    </section>
  );
}
