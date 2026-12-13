import { FormattedDateTime } from "@/components/formatted-date-time";
import { SectionLabel } from "@/components/ui/section-label";
import {
  changesWithin,
  chronology,
  type ChronologyEntry,
  type SettingChange,
} from "@/lib/machines/capture-chronology";
import {
  observationSourceLabel,
  recordedUnitLabel,
  readingsInContractOrder,
} from "@/lib/machines/charting";
import type { RecordedReading } from "@/lib/machines/machine-queries";
import {
  recordedProfile,
  findMode,
  modeFields,
} from "@/lib/machines/profile-contract";
import type { MachineMode, MachineProfile } from "@/lib/machines/profile-contract";

export type MachineRecordedSetupsProps = {
  readings: RecordedReading[];
  unavailable?: boolean;
  catalogue: readonly MachineProfile[];
  unitNames?: Readonly<Record<string, string>>;
};

function formatValue(r: RecordedReading): string {
  if (r.value.kind === "absent") {
    return r.value.reason === "not-applicable"
      ? "N/A"
      : r.value.reason === "not-legible"
        ? "not legible"
        : "not recorded";
  }
  if (r.value.kind === "text") return r.value.value;
  const own = String(r.value.value).split(".")[1]?.length ?? 0;
  return r.value.value.toFixed(Math.max(r.decimals, own));
}

function renderableInstant(iso: string): string | null {
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

function ClockTime({ iso }: { iso: string }) {
  return <FormattedDateTime iso={iso} format="time" />;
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

function labelsFor(
  entry: ChronologyEntry,
  catalogue: readonly MachineProfile[],
): {
  labels: Map<string, string>;
  stageLabels: Map<string, string>;
  historical: boolean;
  mode: MachineMode | undefined;
} {
  const profile = recordedProfile(catalogue, entry.profileId, entry.profileVersion);
  const historical = !profile;
  const labels = new Map<string, string>();
  const mode = profile ? findMode(profile, entry.modeKey) : undefined;
  if (mode) {
    for (const { field, stageKey } of modeFields(mode)) {
      labels.set(`${stageKey ?? ""}::${field.key}`, field.nativeLabel);
    }
  }
  const stageLabels = new Map<string, string>();
  if (mode) {
    for (const stage of mode.stages) stageLabels.set(stage.key, stage.nativeLabel);
  }
  return { labels, stageLabels, historical, mode };
}

function ChangeLine({
  change,
  catalogue,
}: {
  change: SettingChange;
  catalogue: readonly MachineProfile[];
}) {
  const profile = recordedProfile(catalogue, change.to.profileId, change.to.profileVersion);
  const mode = profile ? findMode(profile, change.to.modeKey) : undefined;
  let label = change.to.fieldKey;
  if (mode) {
    for (const { field, stageKey } of modeFields(mode)) {
      if (
        field.key === change.to.fieldKey &&
        (stageKey ?? null) === change.stageKey
      ) {
        label = field.nativeLabel;
      }
    }
  }

  const stage =
    change.stageKey === null
      ? null
      : ((mode
          ? mode.stages.find((s) => s.key === change.stageKey)?.nativeLabel
          : undefined) ?? change.stageKey);
  const at = renderableInstant(change.to.recordedAt);
  return (
    <li
      className="text-sm text-neutral-700 dark:text-neutral-300"
      data-testid={
        change.stageKey === null
          ? `recorded-change-${change.groupKey}-${change.fieldKey}`
          : `recorded-change-${change.groupKey}-${change.stageKey}-${change.fieldKey}`
      }
    >
      {stage && (
        <span className="text-neutral-500" data-testid="recorded-change-stage">
          {stage}
        </span>
      )}
      {stage && <span className="mx-1 text-neutral-400">·</span>}
      <span className="text-neutral-500">{label}</span>{" "}
      <span className={change.from.value.kind === "text" ? "font-medium whitespace-break-spaces [overflow-wrap:anywhere]" : "font-medium"}>{formatValue(change.from)}</span>
      {recordedUnitLabel(change.from.nativeUnit) ? (
        <span className="ml-0.5 text-neutral-500">
          {recordedUnitLabel(change.from.nativeUnit)}
        </span>
      ) : null}
      <span className="mx-1.5 text-neutral-500" aria-label="changed to">
        →
      </span>
      <span className={change.to.value.kind === "text" ? "font-medium whitespace-break-spaces [overflow-wrap:anywhere]" : "font-medium"}>{formatValue(change.to)}</span>
      {recordedUnitLabel(change.to.nativeUnit) ? (
        <span className="ml-0.5 text-neutral-500">
          {recordedUnitLabel(change.to.nativeUnit)}
        </span>
      ) : null}
      {at && (
        <span className="ml-2 text-xs text-neutral-500">
          <ClockTime iso={at} />
        </span>
      )}
    </li>
  );
}

export function MachineRecordedSetups({
  readings,
  catalogue,
  unitNames = {},
  unavailable = false,
}: MachineRecordedSetupsProps) {
  if (unavailable) {
    return (
      <div
        className="flex flex-col gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-800"
        data-testid="machine-recorded-setups-unavailable"
      >
        <SectionLabel size="caption">Recorded this treatment</SectionLabel>
        <p className="text-xs text-amber-700 dark:text-amber-500" role="status">
          What is already recorded on this treatment could not be read just
          now. This is NOT the same as nothing being recorded - do not re-enter
          settings on the assumption that they are missing, because a capture
          cannot be edited and a second one appends. Reload before recording
          anything you may already have saved.
        </p>
      </div>
    );
  }

  if (readings.length === 0) return null;

  const entries = chronology(readings);
  const changes = changesWithin(entries);

  return (
    <div
      className="flex flex-col gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-800"
      data-testid="machine-recorded-setups"
    >
      <SectionLabel size="caption">Recorded this treatment</SectionLabel>

      <p className="text-xs text-neutral-500" data-testid="recorded-setups-note">
        {entries.length === 1
          ? "One capture is recorded against this treatment."
          : `${entries.length} captures are recorded against this treatment.`}{" "}
        Each one is permanent and cannot be edited. A setting that changes
        during the treatment is recorded as a new capture. The earlier one
        stays.
      </p>

      <ol className="flex flex-col gap-2">
        {entries.map((entry) => {
          const { labels, stageLabels, historical, mode } = labelsFor(entry, catalogue);
          const at = renderableInstant(entry.recordedAt);
          const unitName = unitNames[entry.deviceId] ?? null;
          return (
            <li
              key={entry.captureId ?? `${entry.groupKey}:${entry.revision}:${entry.recordedAt}`}
              className="flex flex-col gap-0.5"
              data-testid={`recorded-capture-${entry.groupKey}-${entry.revision}`}
            >
              <p className="text-xs text-neutral-500">
                {at && (
                  <span data-testid="recorded-capture-when">
                    <ClockTime iso={at} />
                  </span>
                )}
                {entry.channels.length > 0 && (
                  <span className="ml-2">Channels {entry.channels.join(", ")}</span>
                )}
                {entry.revision > 1 && (
                  <span className="ml-2">capture {entry.revision}</span>
                )}
                {unitName && <span className="ml-2">{unitName}</span>}
              </p>

              {[...byStage(readingsInContractOrder(entry.readings, mode)).entries()].map(([stageKey, stageRows]) => (
              <div key={stageKey ?? ""} className="flex flex-col gap-0.5">
              {stageKey !== null && (
                <span
                  className="text-xs font-medium text-neutral-500"
                  data-testid={`recorded-stage-${entry.groupKey}-${stageKey}`}
                >
                  {stageLabels.get(stageKey) ?? stageKey}
                </span>
              )}
              <ul className="flex flex-wrap gap-x-4 gap-y-1">
                {stageRows.map((r) => (
                  <li
                    key={`${r.stageKey ?? ""}:${r.fieldKey}`}
                    className="text-sm text-neutral-700 dark:text-neutral-300"
                  >
                    <span className="text-neutral-500">
                      {labels.get(`${r.stageKey ?? ""}::${r.fieldKey}`) ??
                        r.fieldKey}
                    </span>{" "}
                    <span className={r.value.kind === "text" ? "font-medium whitespace-break-spaces [overflow-wrap:anywhere]" : "font-medium"}>{formatValue(r)}</span>
                    {recordedUnitLabel(r.nativeUnit) ? (
                      <span className="ml-0.5 text-neutral-500">
                        {recordedUnitLabel(r.nativeUnit)}
                      </span>
                    ) : null}
                    {observationSourceLabel(r.observationSource) ? (
                      <span
                        className="ml-1 text-xs text-neutral-500"
                        data-testid={
                          r.stageKey
                            ? `recorded-source-${r.stageKey}-${r.fieldKey}`
                            : `recorded-source-${r.fieldKey}`
                        }
                      >
                        ({observationSourceLabel(r.observationSource)})
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
              </div>
              ))}
              {historical && (
                <span className="text-xs text-neutral-500">
                  The field contract has changed since this was recorded, so the
                  recorded keys are shown rather than today&apos;s labels.
                </span>
              )}
            </li>
          );
        })}
      </ol>

      {changes.length > 0 && (
        <div className="flex flex-col gap-0.5" data-testid="recorded-changes">
          <SectionLabel size="caption">Changed during this treatment</SectionLabel>
          <ul className="flex flex-col gap-0.5">
            {changes.map((c) => (
              <ChangeLine
                key={`${c.groupKey}:${c.stageKey ?? ""}:${c.fieldKey}:${c.to.recordedAt}`}
                change={c}
                catalogue={catalogue}
              />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
