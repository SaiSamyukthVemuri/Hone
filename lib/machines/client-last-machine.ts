import { currentProfile, type MachineProfile } from "./profile-contract";
import { studioHasXcell, type XcellStanding } from "./enabled-machines";
import { selectableDevices, type SelectionScope, type StudioDevice } from "./selection";
import { XCELL_PUR_PROFILE_ID } from "./xcell-pur";

export type ClientLastMachineRow = { profileId: string | null; deviceId: string | null; modeKey: string | null; thisVisit?: true };
export type ClientLastMachineChoice = { deviceId: string | null; modeKey: string | null; legacy: boolean };

export function validateClientLastMachine(input: {
  last: ClientLastMachineRow | null;
  scope: SelectionScope;
  devices: readonly StudioDevice[];
  catalogue: readonly MachineProfile[];
  legacyProfileId: string | null;
  xcell: XcellStanding;
}): ClientLastMachineChoice | null {
  const { last } = input;
  if (!last) return null;
  const hit = last.deviceId
    ? selectableDevices(input.scope, input.devices, input.catalogue).find((s) => s.device.deviceId === last.deviceId)
    : undefined;
  if (hit) {
    const profile = currentProfile(input.catalogue, hit.device.profileId);
    const active = profile?.modes.some((m) => m.availability === "active" && m.key === last.modeKey) ?? false;
    return { deviceId: last.deviceId, modeKey: active ? last.modeKey : null, legacy: false };
  }
  const onXcell = last.deviceId
    ? last.thisVisit === true && last.profileId === XCELL_PUR_PROFILE_ID
    : last.profileId === input.legacyProfileId;
  // Constraint: an xCell of this visit carries on; one from an earlier visit needs a studio that has one.
  const xcellKnown = last.thisVisit ? input.xcell !== "removed" : studioHasXcell(input.xcell, input.devices) === true;
  return input.legacyProfileId && onXcell && xcellKnown ? { deviceId: null, modeKey: null, legacy: true } : null;
}
