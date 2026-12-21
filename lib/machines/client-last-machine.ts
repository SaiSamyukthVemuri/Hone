import { currentProfile, type MachineProfile } from "./profile-contract";
import { xcellStandingBeside, type XcellStanding } from "./enabled-machines";
import { selectableDevices, type SelectionScope, type StudioDevice } from "./selection";

export type ClientLastMachineRow = { profileId: string | null; deviceId: string | null; modeKey: string | null; modeOnly?: true };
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
  if (last.deviceId) {
    const hit = selectableDevices(input.scope, input.devices, input.catalogue).find(
      (s) => s.device.deviceId === last.deviceId,
    );
    if (!hit) return null;
    const profile = currentProfile(input.catalogue, hit.device.profileId);
    const active = profile?.modes.some((m) => m.availability === "active" && m.key === last.modeKey) ?? false;
    return { deviceId: last.deviceId, modeKey: active ? last.modeKey : null, legacy: false };
  }
  // Constraint: an area that stored only a mode never named its machine, so it needs an owned xCell.
  const xcell = xcellStandingBeside(input.xcell, selectableDevices(input.scope, input.devices, input.catalogue).length > 0);
  const xcellKnown = xcell === "owned" || (xcell === "used" && !last.modeOnly);
  if (input.legacyProfileId && last.profileId === input.legacyProfileId && xcellKnown) {
    return { deviceId: null, modeKey: null, legacy: true };
  }
  return null;
}
