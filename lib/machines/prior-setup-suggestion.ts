import { MACHINE_CATALOGUE } from "./catalogue";
import {
  selectableDevices,
  type SelectionScope,
  type StudioDevice,
} from "./selection";
import type { MachineProfile } from "./profile-contract";

export type SuggestedMachine = { deviceId: string; displayName: string };

export function suggestMachineFromPriorSetup(input: {
  scope: SelectionScope;
  remembered: "none" | "selected" | "unavailable" | "not-verified";
  priorDeviceIds: readonly string[];
  devices: readonly StudioDevice[];
  catalogue?: readonly MachineProfile[];
}): SuggestedMachine | null {
  if (input.remembered !== "none") return null;
  const distinct = [...new Set(input.priorDeviceIds)];
  if (distinct.length !== 1) return null;
  const hit = selectableDevices(
    input.scope,
    input.devices,
    input.catalogue ?? MACHINE_CATALOGUE,
  ).find((s) => s.device.deviceId === distinct[0]);
  return hit
    ? { deviceId: hit.device.deviceId, displayName: hit.device.displayName }
    : null;
}
