import type { MachineProfile } from "./profile-contract";
import { LEGACY_MACHINE_PROFILE_ID, UNSPECIFIED_XCELL_LABEL } from "./legacy-machine";
import { STUDIO_MACHINE_MODELS } from "./studio-machine-settings";
import { XCELL_PUR_PROFILE_ID } from "./xcell-pur";

// Constraint: the name stored on an auto-registered xCell Pur unit; the unique index on it refuses a second one.
export const XCELL_ONE_CHOICE_LABEL = "Dectro xCell";

type Named = Pick<MachineProfile, "profileId" | "manufacturer" | "model" | "variant">;

const SETTINGS_NAMES: ReadonlyMap<string, string> = new Map(STUDIO_MACHINE_MODELS.map((m) => [m.modelId, m.name]));

export function machineModelLabel(p: Named): string {
  const settingsName = SETTINGS_NAMES.get(p.profileId);
  if (settingsName) return `${settingsName}${p.variant ? ` (${p.variant})` : ""}`;
  if (p.profileId === LEGACY_MACHINE_PROFILE_ID) return UNSPECIFIED_XCELL_LABEL;
  return `${p.manufacturer} ${p.model}${p.variant ? ` (${p.variant})` : ""}`;
}

export function machineUnitLabel(device: { displayName: string }, p: Named): string {
  const model = machineModelLabel(p);
  const autoNamed = device.displayName === model || (p.profileId === XCELL_PUR_PROFILE_ID && device.displayName === XCELL_ONE_CHOICE_LABEL);
  return autoNamed ? model : `${device.displayName} · ${model}`;
}

export function registrableProfiles<T extends Pick<MachineProfile, "profileId">>(
  profiles: readonly T[],
  liveUnits: ReadonlyArray<{ profileId: string }>,
  xcellAllowed: boolean,
): T[] {
  const hasXcellUnit = liveUnits.some((u) => u.profileId === XCELL_PUR_PROFILE_ID);
  return profiles.filter((p) => !(p.profileId === XCELL_PUR_PROFILE_ID && (hasXcellUnit || !xcellAllowed)));
}
