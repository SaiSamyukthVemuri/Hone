import { machineModelLabel } from "@/lib/machines/display-name";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { SectionLabel } from "@/components/ui/section-label";
import {
  observationSourceLabel,
  recordedUnitLabel,
  readingsInContractOrder,
} from "@/lib/machines/charting";
import type { RecordedReading } from "@/lib/machines/machine-queries";
import type { MachineProfile } from "@/lib/machines/profile-contract";
import {
  recordedProfile,
  findMode,
  modeFields,
} from "@/lib/machines/profile-contract";

export type MachinePriorSetupProps = {
  readings: RecordedReading[];
  catalogue: readonly MachineProfile[];
  /**
   * Recorded unit id -> the studio's own name for it.
   *
   * A NAME MAP, not the inventory. The first version of this took
   * `StudioDevice[]` and looked the unit up in it, which could never resolve a
   * RETIRED unit: `listStudioMachines` excludes those in SQL so they cannot
   * reach a picker, so the production device list never contains one. The
   * retired-unit test passed only because it injected a retired device
   * directly - a fixture creating a state the loader cannot produce
   * (Codex, 27061e88).
   *
   * The server now names the recorded units by id through `machinesByIds`,
   * which has no retired filter, and passes only what this component needs.
   */
  unitNames?: Readonly<Record<string, string>>;
  unavailable?: boolean;
};

function formatValue(r: RecordedReading): string {
  if (r.value.kind === "absent") {
    return r.value.reason === "not-applicable"
      ? "—"
      : r.value.reason === "not-legible"
        ? "not legible"
        : "not recorded";
  }
  if (r.value.kind === "text") return r.value.value;
  const own = String(r.value.value).split(".")[1]?.length ?? 0;
  return r.value.value.toFixed(Math.max(r.decimals, own));
}

function fieldIdentity(stageKey: string | null | undefined, fieldKey: string) {
  return `${stageKey ?? ""}::${fieldKey}`;
}

function byStage(
  rows: readonly RecordedReading[],
): Map<string | null, RecordedReading[]> {
  const out = new Map<string | null, RecordedReading[]>();
  for (const r of rows) {
    const key = r.stageKey ?? null;
    out.set(key, [...(out.get(key) ?? []), r]);
  }
  return out;
}

export function MachinePriorSetup({
  readings,
  catalogue,
  unitNames = {},
  unavailable = false,
}: MachinePriorSetupProps) {
  // THE READ FAILED, WHICH IS NOT "NO PREVIOUS TREATMENT".
  //
  // Checked BEFORE the empty case, because a failed read arrives with no
  // readings and would otherwise render as silence — telling her this
  // client has never been treated on a machine, so she charts without
  // reference to settings that exist (Codex, #860 4300759932 found the
  // same conflation on the recorded-history read; this one came from
  // enumerating every failure-to-empty conversion).
  //
  // Quieter copy than the recorded-history warning, and deliberately: that
  // one is preventing a DUPLICATE IMMUTABLE CAPTURE, while this is
  // reference material she can work without. It says what happened and
  // does not alarm.
  if (unavailable) {
    return (
      <div
        className="flex flex-col gap-1 border-t border-neutral-200 pt-3 dark:border-neutral-800"
        data-testid="machine-prior-setup-unavailable"
      >
        <SectionLabel size="caption">Previous treatment</SectionLabel>
        <p className="text-xs text-neutral-600 dark:text-neutral-400" role="status">
          Previous settings could not be loaded just now. This does NOT mean
          there are none — reload if you want to see them before charting.
        </p>
      </div>
    );
  }

  if (readings.length === 0) return null;

  const first = readings[0]!;
  const profile = recordedProfile(catalogue, first.profileId, first.profileVersion);
  const historical = !profile;
  const mode = profile ? findMode(profile, first.modeKey) : undefined;

  const labels = new Map<string, { label: string }>();
  if (mode) {
    for (const { field, stageKey } of modeFields(mode)) {
      labels.set(fieldIdentity(stageKey, field.key), { label: field.nativeLabel });
    }
  }

  // THE MACHINE'S OWN NAME for each stage, so the grouping below can be
  // labelled the way the practitioner sees it on the unit.
  const stageLabels = new Map<string, string>();
  if (mode) {
    for (const stage of mode.stages) stageLabels.set(stage.key, stage.nativeLabel);
  }

  const byGroup = new Map<string, RecordedReading[]>();
  for (const r of readings) {
    const list = byGroup.get(r.groupKey) ?? [];
    list.push(r);
    byGroup.set(r.groupKey, list);
  }

  const machine = profile
    ? machineModelLabel(profile)
    : first.profileId;

  const unitName = unitNames[first.deviceId] ?? null;

  // WHEN IT WAS RECORDED, from the reading's own timestamp.
  //
  // The DATE only, deliberately: a time of day invites reading it as "the
  // setting at that moment", and with several groups these rows can carry
  // different instants. The date answers the question that matters - this is a
  // previous visit, not today - without implying a precision the row set does
  // not have.
  // THE INSTANT, VALIDATED BUT NOT FORMATTED HERE (Codex, #860 4309128374).
  //
  // Formatting it in this component used the RUNTIME's default locale and
  // timezone, which differs between Node and the browser - a hydration
  // mismatch, and near midnight a different DAY on a clinical record.
  // `FormattedDateTime` is the page's own answer for an instant: SSR renders
  // nothing, the browser fills in its own zone on mount. `recorded_at` is a
  // `timestamptz` and therefore a real instant, which
  // `lib/clinical-notes/clinical-date.ts` says belongs in the viewer's zone -
  // and `CopyPreviousAreasPanel` already renders a previous VISIT's date this
  // way on the same screen.
  //
  // Still validated here, because an unparseable value must read as "Recorded
  // earlier" rather than as an empty space.
  const recordedIso = (() => {
    const iso = first.recordedAt;
    if (!iso) return null;
    return Number.isNaN(Date.parse(iso)) ? null : iso;
  })();

  return (
    <div
      className="flex flex-col gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-800"
      data-testid="machine-prior-setup"
    >
      <SectionLabel size="caption">Previous treatment</SectionLabel>
      <p className="text-sm text-neutral-700 dark:text-neutral-300">
        {unitName ? (
          <>
            <span data-testid="prior-setup-unit">{unitName}</span>
            <span className="ml-1.5 text-neutral-500">{machine}</span>
          </>
        ) : (
          machine
        )}
        <span className="ml-2 text-neutral-500">
          {historical ? first.modeKey : (mode?.nativeLabel ?? first.modeKey)}
        </span>
        {recordedIso && (
          <span className="ml-2 text-neutral-500" data-testid="prior-setup-when">
            <FormattedDateTime iso={recordedIso} format="date" />
          </span>
        )}
      </p>
      <p
        className="text-xs text-neutral-500"
        data-testid="prior-setup-reference-note"
      >
        For reference only — these are the previous values, not today&apos;s
        entries. Enter today&apos;s settings below.
      </p>

      {[...byGroup.entries()].map(([groupKey, rows]) => (
        <div key={groupKey} className="flex flex-col gap-0.5">
          {rows[0]!.channels.length > 0 && (
            <span className="text-xs text-neutral-500">
              Channels {rows[0]!.channels.join(", ")}
            </span>
          )}
          {/*
            GROUPED BY STAGE, because the machine groups them that way
            (Codex, #860 4301851853). A staged profile repeats native labels
            across its components - MultiPlex has "Duration" under both
            "Slow thermolysis" and "Snap" - so one flat list cannot say
            which value belongs to which, and guidance that cannot be
            attributed cannot be reproduced.

            An UNSTAGED profile has exactly one bucket with a null key and
            renders exactly as before, with no heading.
          */}
          {[...byStage(readingsInContractOrder(rows, mode)).entries()].map(([stageKey, stageRows]) => (
          <div key={stageKey ?? ""} className="flex flex-col gap-0.5">
          {stageKey !== null && (
            <span
              className="text-xs font-medium text-neutral-500"
              data-testid={`prior-setup-stage-${stageKey}`}
            >
              {stageLabels.get(stageKey) ?? stageKey}
            </span>
          )}
          <ul className="flex flex-wrap gap-x-4 gap-y-1">
            {stageRows.map((r) => {
              const named = labels.get(fieldIdentity(r.stageKey, r.fieldKey));
              return (
                <li
                  key={`${groupKey}:${r.stageKey ?? ""}:${r.fieldKey}`}
                  className="text-sm text-neutral-700 dark:text-neutral-300"
                  data-testid={
                    r.stageKey
                      ? `prior-setup-${groupKey}-${r.stageKey}-${r.fieldKey}`
                      : `prior-setup-${groupKey}-${r.fieldKey}`
                  }
                >
                  <span className="text-neutral-500">
                    {named?.label ?? r.fieldKey}
                  </span>{" "}
                  <span className={r.value.kind === "text" ? "font-medium whitespace-break-spaces [overflow-wrap:anywhere]" : "font-medium"}>{formatValue(r)}</span>
                  {/*
                    ALWAYS THE RECORDED UNIT. Never the catalogue's, not even
                    as a preference when the versions appear to match.
                    This first suppressed the unit with the label, showing bare
                    numbers like "120" with no µA, mA or ms - which defeats the
                    entire reason a reading stores its own native unit. The
                    repair fell back to `r.nativeUnit`, which still PREFERRED
                    today's metadata whenever a version matched, and that is
                    the same defect one step quieter: the published database
                    contract is immutable per version, but the application
                    catalogue is a source file that can have a unit edited
                    without a version bump, and nothing enforces agreement
                    between the two for the same version number. Today's
                    opinion would then be printed on an older measurement.
                    `nativeUnit` is what the contract said at capture time, so
                    it is the only unit that cannot go obsolete. Where the
                    catalogue is honest the two strings are identical and
                    nothing is lost (Codex, 87c88017).
                  */}
                  {/*
                    THROUGH THE SENTINEL RULE, which this printed straight
                    past. `device-display` and `none` are not units: rendering
                    them literally put "1.25 device-display" in PREVIOUS
                    TREATMENT while the recorded-history surface beside it
                    showed the same reading as plain "1.25" (Codex, #860
                    4296709059, the same defect that was repaired there in
                    4288424526 and not here). A real unit, including a
                    historical one, still prints verbatim.
                  */}
                  {recordedUnitLabel(r.nativeUnit) ? (
                    <span className="ml-0.5 text-neutral-500">
                      {recordedUnitLabel(r.nativeUnit)}
                    </span>
                  ) : null}
                  {observationSourceLabel(r.observationSource) ? (
                    <span
                      className="ml-1 text-xs text-neutral-500"
                      data-testid={`prior-source-${r.fieldKey}`}
                    >
                      ({observationSourceLabel(r.observationSource)})
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
          </div>
          ))}
        </div>
      ))}

      {/*
        ONE DATE, ONE TIMEZONE (Codex, #860 4301722743).

        This footer formatted the instant with `toISOString()` while the
        heading above used `toLocaleDateString()`. For a capture near
        midnight UTC a practitioner in a negative offset read "Oct 16, 2026"
        in the heading and "Recorded 2026-10-17" directly beneath it, for ONE
        setup — which reads as two visits.

        It reuses the heading's own derived value rather than formatting a
        second time, so the two cannot drift apart again. That also removes a
        latent throw: `new Date(invalid).toISOString()` raises a RangeError,
        where the shared value is simply null.
      */}
      <p className="text-xs text-neutral-500">
        {recordedIso ? (
          <>
            Recorded <FormattedDateTime iso={recordedIso} format="date" />
          </>
        ) : (
          "Recorded earlier"
        )}
        {historical
          ? ". The field contract has changed since, so the recorded keys are shown rather than today's labels."
          : "."}
      </p>
    </div>
  );
}
