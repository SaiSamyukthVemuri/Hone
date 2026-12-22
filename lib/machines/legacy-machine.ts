import { currentProfile, type MachineProfile } from "./profile-contract";

export const LEGACY_MACHINE_PROFILE_ID = "dectro-apilus:xcell";

// Constraint: owner decision 22 Dec 2026, every xCell record is an Apilus XCell Pur, registered or not (HON-81).
export const XCELL_PUR_NAME = "Apilus XCell Pur";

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
    label: XCELL_PUR_NAME,
  };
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
