import { machineModelLabel, shownUnitName } from "@/lib/machines/display-name";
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
  unitNames?: Readonly<Record<string, string>>;
  unavailable?: boolean;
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
  if (unavailable) {
    return (
      <div
        className="flex flex-col gap-1 border-t border-neutral-200 pt-3 dark:border-neutral-800"
        data-testid="machine-prior-setup-unavailable"
      >
        <SectionLabel size="caption">Previous treatment</SectionLabel>
        <p className="text-xs text-neutral-600 dark:text-neutral-400" role="status">
          Previous settings could not be loaded just now. This does NOT mean
          there are none. Reload if you want to see them before charting.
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

  const storedUnitName = unitNames[first.deviceId] ?? null;
  const unitName = storedUnitName === null ? null : shownUnitName(storedUnitName, first.profileId);
  const machine = profile
    ? machineModelLabel(profile)
    : first.profileId;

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
        {unitName && unitName !== machine ? (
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
        For reference only. These are the previous values, not today&apos;s
        entries. Enter today&apos;s settings below.
      </p>

      {[...byGroup.entries()].map(([groupKey, rows]) => (
        <div key={groupKey} className="flex flex-col gap-0.5">
          {rows[0]!.channels.length > 0 && (
            <span className="text-xs text-neutral-500">
              Channels {rows[0]!.channels.join(", ")}
            </span>
          )}

          <div className="flex flex-wrap gap-x-8 gap-y-2">
          {[...byStage(readingsInContractOrder(rows, mode)).entries()].map(([stageKey, stageRows]) => (
          <div key={stageKey ?? ""} className={stageKey === null ? "flex w-full flex-col gap-0.5" : "flex flex-col gap-0.5"}>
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
                  data-absent={r.value.kind === "absent" ? "" : undefined}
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
        </div>
      ))}

      <p data-field-help={historical ? undefined : ""} className="text-xs text-neutral-500">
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
