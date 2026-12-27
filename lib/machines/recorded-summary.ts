import { chronology, type ChronologyEntry } from "@/lib/machines/capture-chronology";
import { readingsInContractOrder, recordedUnitLabel } from "@/lib/machines/charting";
import { machineModelLabel } from "@/lib/machines/display-name";
import { isRetiredFromNewEntry } from "@/lib/machines/entry-policy";
import type { RecordedReading } from "@/lib/machines/machine-queries";
import { findMode, modeFields, recordedProfile } from "@/lib/machines/profile-contract";
import type { MachineMode, MachineProfile } from "@/lib/machines/profile-contract";
import type { MachineSetupReading, MachineSetupSummary } from "@/lib/sessions/machine-setup-line";

export function formatRecordedValue(r: Pick<RecordedReading, "value" | "decimals">): string {
  if (r.value.kind === "absent") {
    return r.value.reason === "not-applicable"
      ? "not applicable"
      : r.value.reason === "not-legible"
        ? "not legible"
        : "not recorded";
  }
  if (r.value.kind === "text") return r.value.value;
  const own = String(r.value.value).split(".")[1]?.length ?? 0;
  return r.value.value.toFixed(Math.max(r.decimals, own));
}

export function recordedFieldLabels(
  entry: Pick<ChronologyEntry, "profileId" | "profileVersion" | "modeKey">,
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

const readingKey = (r: RecordedReading) => `${r.groupKey}::${r.stageKey ?? ""}::${r.fieldKey}`;

export type CurrentMachineReadings = {
  latest: ChronologyEntry;
  readings: RecordedReading[];
  isEarlier: (r: RecordedReading) => boolean;
};

export function currentMachineReadings(readings: readonly RecordedReading[]): CurrentMachineReadings | null {
  if (readings.length === 0) return null;
  const entries = chronology(readings);
  const latest = entries[entries.length - 1];
  if (!latest) return null;
  const latestByGroup = new Map<string, (typeof entries)[number]>();
  const retired = new Map<string, RecordedReading>();
  for (const entry of entries) {
    if (
      entry.deviceId !== latest.deviceId
      || entry.profileId !== latest.profileId
      || entry.profileVersion !== latest.profileVersion
      || entry.modeKey !== latest.modeKey
    ) continue;
    latestByGroup.set(entry.groupKey, entry);
    for (const r of entry.readings) {
      if (isRetiredFromNewEntry(r.profileId, r.modeKey, r.fieldKey)) retired.set(readingKey(r), r);
    }
  }
  const current = new Map<string, RecordedReading>(retired);
  const inLatest = new Set<string>();
  for (const entry of latestByGroup.values()) {
    for (const r of entry.readings) {
      current.set(readingKey(r), r);
      inLatest.add(readingKey(r));
    }
  }
  return { latest, readings: [...current.values()], isEarlier: (r) => !inLatest.has(readingKey(r)) };
}

export function latestMachineSetup(
  readings: readonly RecordedReading[],
  catalogue: readonly MachineProfile[],
): MachineSetupSummary | null {
  const now = currentMachineReadings(readings);
  if (!now) return null;
  const { latest } = now;
  const groups = [...new Set(now.readings.map((r) => r.groupKey))];
  const groupLabel = (r: RecordedReading) =>
    groups.length < 2 ? null : r.channels.length > 0 ? `Channels ${r.channels.join(", ")}` : r.groupKey;
  const profile = recordedProfile(catalogue, latest.profileId, latest.profileVersion);
  const { labels, stageLabels, mode } = recordedFieldLabels(latest, catalogue);
  const out: MachineSetupReading[] = groups
    .flatMap((g) => readingsInContractOrder(now.readings.filter((r) => r.groupKey === g), mode))
    .filter((r) => !(r.value.kind === "absent" && r.value.reason === "not-applicable"))
    .map((r) => {
      const field = labels.get(`${r.stageKey ?? ""}::${r.fieldKey}`) ?? r.fieldKey;
      const stage = r.stageKey === null ? null : (stageLabels.get(r.stageKey) ?? r.stageKey);
      const unit = recordedUnitLabel(r.nativeUnit);
      return {
        label: [groupLabel(r), stage, now.isEarlier(r) ? `${field} (earlier reading)` : field].filter(Boolean).join(" · "),
        value: unit ? `${formatRecordedValue(r)} ${unit}` : formatRecordedValue(r),
      };
    });
  return { machine: profile ? machineModelLabel(profile) : null, readings: out };
}
