import { isRetiredFromNewEntry } from "@/lib/machines/entry-policy";
import { validateReading } from "@/lib/machines/validate-reading";
import { catalogueForRuntime } from "@/lib/machines/synthetic-profile";
import type { MachineProfile } from "@/lib/machines/profile-contract";
import type { StudioDevice } from "@/lib/machines/selection";
import { OBSERVATION_SOURCES } from "@/lib/machines/machine-queries";
import type {
  ReadingInputRow,
  ReadingSubmission,
} from "@/lib/machines/machine-queries";

export function validateSubmittedReadings(
  device: StudioDevice,
  profile: MachineProfile,
  modeKey: string,
  readings: readonly ReadingSubmission[],
  channels: readonly number[],
): { rows: ReadingInputRow[] } | { error: string } {
  const rows: ReadingInputRow[] = [];
  for (const r of readings) {
    if (isRetiredFromNewEntry(profile.profileId, modeKey, r.fieldKey)) {
      return { error: "That reading is no longer recorded on new charts." };
    }
    if (!OBSERVATION_SOURCES.includes(r.observationSource)) {
      return { error: "That is not a recognised way of observing a reading." };
    }
    const reading = (channel: number | null) => ({
      profileId: profile.profileId,
      version: device.profileVersion,
      modeKey,
      stageKey: r.stageKey,
      fieldKey: r.fieldKey,
      value: r.value,
      source: r.observationSource,
      ...(channel === null ? {} : { channel }),
    });
    const options = {
      installedOptions: device.installedOptions,
      catalogue: catalogueForRuntime(process.env, device.studioId),
    };
    const first: number | null = channels.length > 0 ? channels[0]! : null;
    const checked = validateReading(reading(first), options);
    if (!checked.ok) return { error: checked.message };
    for (const channel of channels.slice(1)) {
      const also = validateReading(reading(channel), options);
      if (!also.ok) return { error: also.message };
    }
    rows.push({
      stageKey: r.stageKey,
      fieldKey: r.fieldKey,
      nativeUnit: checked.field.unit ?? "none",
      decimals: checked.field.decimals,
      observationSource: r.observationSource,
      value: checked.recorded,
    });
  }
  return { rows };
}
