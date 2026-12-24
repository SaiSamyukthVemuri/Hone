import type { MachineProfile } from "./profile-contract";
import { LEGACY_MACHINE_PROFILE_ID, UNSPECIFIED_MACHINE_LABEL, XCELL_PUR_LABEL } from "./legacy-machine";
import { XCELL_PUR_PROFILE_ID } from "./xcell-pur";

// Constraint: the name stored on an auto-registered xCell Pur unit; the unique index on it refuses a second one.
export const XCELL_ONE_CHOICE_LABEL = "Dectro xCell";

type Named = Pick<MachineProfile, "profileId" | "manufacturer" | "model" | "variant">;

// Constraint: kept equal to the Settings names by a test; importing them pulls Settings into the client page.
const SETTINGS_NAMES: ReadonlyMap<string, string> = new Map([
  [XCELL_PUR_PROFILE_ID, XCELL_PUR_LABEL],
  [LEGACY_MACHINE_PROFILE_ID, XCELL_PUR_LABEL],
  ["dectro-apilus:xcell-pro", "Apilus xCell Pro"],
  ["dectro-apilus:senior-3g", "Apilus Senior 3G"],
  ["dectro-apilus:junior-3g", "Apilus Junior 3G"],
]);

export function machineModelLabel(p: Named): string {
  const settingsName = SETTINGS_NAMES.get(p.profileId);
  if (settingsName) return `${settingsName}${p.variant ? ` (${p.variant})` : ""}`;
  return `${p.manufacturer} ${p.model}${p.variant ? ` (${p.variant})` : ""}`;
}

// Constraint: the placeholder and the old automatic name are both an xCell Pur, so only the model shows.
export function shownUnitName(storedName: string, profileId: string): string {
  const unnamed = profileId === XCELL_PUR_PROFILE_ID && (storedName === XCELL_ONE_CHOICE_LABEL || storedName === UNSPECIFIED_MACHINE_LABEL);
  return unnamed ? XCELL_PUR_LABEL : storedName;
}

export function machineUnitLabel(device: { displayName: string }, p: Named): string {
  const model = machineModelLabel(p);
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
