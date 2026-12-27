import { currentProfile, type MachineProfile } from "./profile-contract";

export const LEGACY_MACHINE_PROFILE_ID = "dectro-apilus:xcell";

// Constraint: an xCell entry without a registered unit is a Pur too. Shown only, never written.
export const XCELL_PUR_LABEL = "Apilus xCell Pur";
export const UNSPECIFIED_MACHINE_LABEL = "Machine not specified";

export const LEGACY_MACHINE_OPTION_VALUE = "legacy:xcell";

export type LegacyMachineOffer = { profileId: string; label: string };

export function legacyMachineOffer(
  catalogue: readonly MachineProfile[],
): LegacyMachineOffer | null {
  const entry = currentProfile(catalogue, LEGACY_MACHINE_PROFILE_ID);
  if (!entry) return null;
  return {
    profileId: entry.profileId,
    label: XCELL_PUR_LABEL,
  };
}

// Constraint: the legacy xCell name is only a label; recorded readings are checked at the switch.
export function isLegacyArea(area: { machine_profile_id?: string | null; studio_machine_id?: string | null }): boolean {
  return (area.machine_profile_id == null || area.machine_profile_id === LEGACY_MACHINE_PROFILE_ID) && area.studio_machine_id == null;
}

export function isNativeMachineBlock(
  block:
    | {
        machine_profile_id?: string | null;
        machine_mode_key?: string | null;
        studio_machine_id?: string | null;
      }
    | null
    | undefined,
): boolean {
  const id = block?.machine_profile_id;
  if (typeof id !== "string" || id.length === 0) return false;
  if (id === LEGACY_MACHINE_PROFILE_ID) return false;
  return block?.machine_mode_key != null || block?.studio_machine_id != null;
}
