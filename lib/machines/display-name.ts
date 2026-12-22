import type { MachineProfile } from "./profile-contract";
import { LEGACY_MACHINE_PROFILE_ID, UNSPECIFIED_XCELL_LABEL } from "./legacy-machine";
import { XCELL_PUR_PROFILE_ID } from "./xcell-pur";

// Constraint: the name stored on an auto-registered xCell Pur unit; the unique index on it refuses a second one.
export const XCELL_ONE_CHOICE_LABEL = "Dectro xCell";

type Named = Pick<MachineProfile, "profileId" | "manufacturer" | "model" | "variant">;

// Constraint: kept equal to the Settings names by a test; importing them pulls Settings into the client page.
const SETTINGS_NAMES: ReadonlyMap<string, string> = new Map([
  [XCELL_PUR_PROFILE_ID, "Apilus XCell Pur"],
  ["dectro-apilus:xcell-pro", "Apilus XCell Pro"],
  ["dectro-apilus:senior-3g", "Apilus Senior 3G"],
  ["dectro-apilus:junior-3g", "Apilus Junior 3G"],
]);

export function machineModelLabel(p: Named): string {
  const settingsName = SETTINGS_NAMES.get(p.profileId);
  if (settingsName) return `${settingsName}${p.variant ? ` (${p.variant})` : ""}`;
  if (p.profileId === LEGACY_MACHINE_PROFILE_ID) return UNSPECIFIED_XCELL_LABEL;
  return `${p.manufacturer} ${p.model}${p.variant ? ` (${p.variant})` : ""}`;
}

export function shownUnitName(storedName: string, profileId: string): string {
  const autoNamed = profileId === XCELL_PUR_PROFILE_ID && storedName === XCELL_ONE_CHOICE_LABEL;
  return autoNamed ? (SETTINGS_NAMES.get(profileId) ?? storedName) : storedName;
}

export function deviceModelLabel(device: { isUnspecified?: boolean }, p: Named): string {
  return device.isUnspecified === true ? UNSPECIFIED_XCELL_LABEL : machineModelLabel(p);
}

export function machineUnitLabel(device: { displayName: string; isUnspecified?: boolean }, p: Named): string {
  const model = deviceModelLabel(device, p);
  const unit = shownUnitName(device.displayName, p.profileId);
  return unit === model ? model : `${unit} · ${model}`;
}

export function registrableProfiles<T extends Pick<MachineProfile, "profileId">>(
  profiles: readonly T[],
  liveUnits: ReadonlyArray<{ profileId: string }>,
  xcellAllowed: boolean,
): T[] {
  const hasXcellUnit = liveUnits.some((u) => u.profileId === XCELL_PUR_PROFILE_ID);
  return profiles.filter((p) => !(p.profileId === XCELL_PUR_PROFILE_ID && (hasXcellUnit || !xcellAllowed)));
}
