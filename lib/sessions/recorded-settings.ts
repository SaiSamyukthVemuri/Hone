import { apilusModalityLabel, ELECTROLYSIS_MODES } from "@/lib/constants";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import { machineModelLabel } from "@/lib/machines/display-name";
import { legacyMachineOffer } from "@/lib/machines/legacy-machine";
import type { RecordedReading } from "@/lib/machines/machine-queries";
import { isMultiplexEntry } from "@/lib/machines/multiplex-entry";
import { currentProfile, findMode, recordedProfile } from "@/lib/machines/profile-contract";
import { currentMachineReadings, formatRecordedValue, latestMachineSetup } from "@/lib/machines/recorded-summary";
import { formatSeconds } from "@/lib/sessions/format-seconds";

type Num = number | string | null | undefined;

export type RecordedSettingsBlock = {
  mode?: string | null;
  apilus_modality?: string | null;
  energy_level?: Num;
  studio_machine_id?: string | null;
  machine_profile_id?: string | null;
  machine_mode_key?: string | null;
};
export type RecordedSettingsEntry = {
  mode?: string | null;
  apilus_modality?: string | null;
  energy_level?: Num;
  thermolysis_duration_seconds?: Num;
  thermolysis_intensity_percent?: Num;
  galvanic_ma?: Num;
  galvanic_duration_seconds?: Num;
  units_of_lye?: Num;
  pulse_count?: Num;
  pulse_delay_seconds?: Num;
  intensity?: Num;
  duration_seconds?: Num;
};
export type RecordedSettings = {
  machine: string | null;
  mode: string | null;
  modality: string | null;
  energyLevel: string | null;
  readings: string[];
};

const has = (v: Num): v is number | string => v !== null && v !== undefined && v !== "";
const seconds = (v: Num) => (has(v) ? (formatSeconds(Number(v)) ?? "").replace(/ seconds?$/, " s") : "");
const pulses = (v: Num) => (has(v) ? `${v} ${Number(v) === 1 ? "pulse" : "pulses"}` : "");
const list = (...parts: string[]) => parts.filter(Boolean).join(" · ");

function nativeSettings(readings: readonly RecordedReading[], block: RecordedSettingsBlock): Omit<RecordedSettings, "machine" | "mode"> {
  const now = currentMachineReadings(readings);
  if (!now) return { modality: null, energyLevel: null, readings: [] };
  const profile = recordedProfile(MACHINE_CATALOGUE, now.latest.profileId, now.latest.profileVersion);
  const modality = (profile ? findMode(profile, now.latest.modeKey)?.nativeLabel : null) ?? now.latest.modeKey ?? block.machine_mode_key ?? null;
  const summary = latestMachineSetup(readings, MACHINE_CATALOGUE);
  const plain = (summary?.readings ?? []).map((r) => `${r.label} ${r.value}`);
  if (!isMultiplexEntry(now.latest.profileId, now.latest.modeKey) || now.readings.some(now.isEarlier) || new Set(now.readings.map((r) => r.groupKey)).size > 1) {
    return { modality, energyLevel: null, readings: plain };
  }
  const value = (key: string) => {
    const found = now.readings.find((r) => r.fieldKey === key && r.value.kind !== "absent");
    return found ? formatRecordedValue(found) : null;
  };
  const el = value("displayed_el");
  const withUnit = (key: string, unit: string) => {
    const v = value(key);
    return v === null ? "" : `${v}${unit}`;
  };
  const stage = (name: string, ...parts: string[]) => (parts.some(Boolean) ? `${name} ${list(...parts)}` : "");
  const interval = withUnit("snap_interval", " s");
  const ul = value("displayed_ul");
  return {
    modality,
    energyLevel: el === null ? null : `EL ${el}`,
    readings: [
      stage("Slow", withUnit("slow_thermolysis_duration", " s"), withUnit("slow_thermolysis_intensity", "%")),
      stage("Flash", withUnit("snap_duration", " s"), withUnit("snap_intensity", "%")),
      list(pulses(value("snap_count")), interval ? `${interval} interval` : "", ul === null ? "" : `UL ${ul}`),
    ].filter(Boolean),
  };
}

export function recordedSettings(
  block: RecordedSettingsBlock,
  entry: RecordedSettingsEntry | null,
  native: { readings: readonly RecordedReading[]; unitName: string | null } | null,
): RecordedSettings {
  if (native) {
    const profile = block.machine_profile_id ? currentProfile(MACHINE_CATALOGUE, block.machine_profile_id) : null;
    return { machine: native.unitName ?? (profile ? machineModelLabel(profile) : null), mode: null, ...nativeSettings(native.readings, block) };
  }
  const ownMode = Boolean(entry?.mode && block.mode && entry.mode !== block.mode);
  const mode = ownMode ? entry!.mode! : (block.mode ?? entry?.mode ?? null);
  const modality = ownMode ? entry!.apilus_modality : block.apilus_modality;
  const el = ownMode ? entry!.energy_level : block.energy_level;
  const legacy = legacyMachineOffer(MACHINE_CATALOGUE);
  const thermo = list(seconds(entry?.thermolysis_duration_seconds), has(entry?.thermolysis_intensity_percent) ? `${entry!.thermolysis_intensity_percent}%` : "");
  const galvanic = list(
    has(entry?.units_of_lye) ? `${entry!.units_of_lye} UL` : "",
    seconds(entry?.galvanic_duration_seconds),
    has(entry?.galvanic_ma) ? `${entry!.galvanic_ma} mA` : "",
  );
  const several = Number(entry?.pulse_count ?? 0) > 1;
  const pulse = list(pulses(entry?.pulse_count), several && has(entry?.pulse_delay_seconds) ? `${seconds(entry!.pulse_delay_seconds)} delay` : "");
  const old = thermo || galvanic ? "" : list(has(entry?.intensity) ? `${entry!.intensity}%` : "", seconds(entry?.duration_seconds));
  const named = Boolean(thermo && galvanic);
  return {
    machine: legacy && block.machine_profile_id === legacy.profileId ? legacy.label : null,
    mode: ELECTROLYSIS_MODES.find((m) => m.value === mode)?.label ?? mode,
    modality: modality ? apilusModalityLabel(modality) : null,
    energyLevel: has(el) ? `EL ${el}` : null,
    readings: [galvanic && named ? `Galvanic ${galvanic}` : galvanic, list(thermo && named ? `Thermolysis ${thermo}` : thermo, pulse), old].filter(Boolean),
  };
}
