import type { MachineProfile } from "./profile-contract";
import { LEGACY_MACHINE_PROFILE_ID, XCELL_PUR_NAME } from "./legacy-machine";
import { UNSPECIFIED_MACHINE_LABEL } from "./unspecified-machine";
import { XCELL_PUR_PROFILE_ID } from "./xcell-pur";

// Constraint: the name stored on an auto-registered xCell Pur unit; the unique index on it refuses a second one.
export const XCELL_ONE_CHOICE_LABEL = "Dectro xCell";

type Named = Pick<MachineProfile, "profileId" | "manufacturer" | "model" | "variant">;

// Constraint: kept equal to the Settings names by a test; importing them pulls Settings into the client page.
const SETTINGS_NAMES: ReadonlyMap<string, string> = new Map([
  [LEGACY_MACHINE_PROFILE_ID, XCELL_PUR_NAME],
  [XCELL_PUR_PROFILE_ID, XCELL_PUR_NAME],
  ["dectro-apilus:xcell-pro", "Apilus XCell Pro"],
  ["dectro-apilus:senior-3g", "Apilus Senior 3G"],
  ["dectro-apilus:junior-3g", "Apilus Junior 3G"],
]);

export function machineModelLabel(p: Named): string {
  const settingsName = SETTINGS_NAMES.get(p.profileId);
  if (settingsName) return `${settingsName}${p.variant ? ` (${p.variant})` : ""}`;
  return `${p.manufacturer} ${p.model}${p.variant ? ` (${p.variant})` : ""}`;
}

// Constraint: Hone stored these two names itself; an owner's own unit name shows as typed.
const STORED_XCELL_NAMES: ReadonlySet<string> = new Set([XCELL_ONE_CHOICE_LABEL, UNSPECIFIED_MACHINE_LABEL]);

export function shownUnitName(storedName: string, profileId: string): string {
  return profileId === XCELL_PUR_PROFILE_ID && STORED_XCELL_NAMES.has(storedName) ? XCELL_PUR_NAME : storedName;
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
