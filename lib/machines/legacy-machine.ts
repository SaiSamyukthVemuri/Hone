import { currentProfile, type MachineProfile } from "./profile-contract";

export const LEGACY_MACHINE_PROFILE_ID = "dectro-apilus:xcell";

export const LEGACY_MACHINE_OPTION_VALUE = "legacy:xcell";

export type LegacyMachineOffer = { profileId: string; label: string };

export function legacyMachineOffer(
  catalogue: readonly MachineProfile[],
): LegacyMachineOffer | null {
  const entry = currentProfile(catalogue, LEGACY_MACHINE_PROFILE_ID);
  if (!entry) return null;
  return {
    profileId: entry.profileId,
    label: [entry.manufacturer, entry.model, entry.variant]
      .filter((part): part is string => Boolean(part))
      .join(" "),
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
