import { chronology, type ChronologyEntry } from "@/lib/machines/capture-chronology";
import { readingsInContractOrder, recordedUnitLabel } from "@/lib/machines/charting";
import { machineModelLabel } from "@/lib/machines/display-name";
import type { RecordedReading } from "@/lib/machines/machine-queries";
import { findMode, modeFields, recordedProfile } from "@/lib/machines/profile-contract";
import type { MachineMode, MachineProfile } from "@/lib/machines/profile-contract";

export function formatRecordedValue(r: Pick<RecordedReading, "value" | "decimals">): string {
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

export type MachineSetupReading = { label: string; value: string };
export type MachineSetupSummary = { machine: string | null; readings: MachineSetupReading[] };
export type MachineSetupRead = MachineSetupSummary | "unavailable";

export function latestMachineSetup(
  readings: readonly RecordedReading[],
  catalogue: readonly MachineProfile[],
): MachineSetupSummary | null {
  if (readings.length === 0) return null;
  const entries = chronology(readings);
  const latest = entries[entries.length - 1];
  if (!latest) return null;
  const current = new Map<string, RecordedReading>();
  for (const entry of entries) {
    if (entry.profileId !== latest.profileId || entry.modeKey !== latest.modeKey) continue;
    for (const r of entry.readings) current.set(`${r.groupKey}::${r.stageKey ?? ""}::${r.fieldKey}`, r);
  }
  const groups = [...new Set([...current.values()].map((r) => r.groupKey))];
  const groupLabel = (r: RecordedReading) =>
    groups.length < 2 ? null : r.channels.length > 0 ? `Channels ${r.channels.join(", ")}` : r.groupKey;
  const profile = recordedProfile(catalogue, latest.profileId, latest.profileVersion);
  const { labels, stageLabels, mode } = recordedFieldLabels(latest, catalogue);
  const out: MachineSetupReading[] = groups
    .flatMap((g) => readingsInContractOrder([...current.values()].filter((r) => r.groupKey === g), mode))
    .filter((r) => !(r.value.kind === "absent" && r.value.reason === "not-applicable"))
    .map((r) => {
      const field = labels.get(`${r.stageKey ?? ""}::${r.fieldKey}`) ?? r.fieldKey;
      const stage = r.stageKey === null ? null : (stageLabels.get(r.stageKey) ?? r.stageKey);
      const unit = recordedUnitLabel(r.nativeUnit);
      return {
        label: [groupLabel(r), stage, field].filter(Boolean).join(" · "),
        value: unit ? `${formatRecordedValue(r)} ${unit}` : formatRecordedValue(r),
      };
    });
  return { machine: profile ? machineModelLabel(profile) : null, readings: out };
}

export const MACHINE_SETUP_UNAVAILABLE_COPY = "Machine settings couldn't be read. Open the session to see them.";

export function machineSetupLine(setup: MachineSetupRead, minutes?: number | null): string {
  if (setup === "unavailable") return MACHINE_SETUP_UNAVAILABLE_COPY;
  const parts: string[] = [];
  if (setup.machine) parts.push(setup.machine);
  for (const r of setup.readings) parts.push(`${r.label} ${r.value}`);
  if (minutes !== null && minutes !== undefined) parts.push(`${minutes} min`);
  return parts.join(" - ");
}
