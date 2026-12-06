import type { Preselect } from "@/lib/machines/preselect";
import type { StudioDevice } from "@/lib/machines/selection";
import { STUDIO_MACHINE_MODELS, type StudioMachineSettings } from "@/lib/machines/studio-machine-settings";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";

const SWITCHED: ReadonlySet<string> = new Set(STUDIO_MACHINE_MODELS.map((m) => m.modelId));
type Pointer = { deviceId: string | null } | null;

/**
 * THE OWNER'S SWITCHES APPLIED TO A NEW AREA'S PICKER.
 *
 * Only a NEW area (no block yet) is affected: an existing block keeps the machine it was charted with, so a treatment saved on a model that is
 * now off, or no longer the default, reopens exactly as it was. With the switches in force (`settings` not null):
 *   - a model that is OFF leaves the list: its units are not offered, and the existing xCell entry is not offered when XCell Pur is off;
 *   - a remembered, suggested or client-last pointer at such a unit is cleared, so a new area cannot start on a machine the owner switched off;
 *   - the studio's default is returned as the lowest-priority preselect (a restored, client-last or remembered machine still wins).
 * Without them (`settings` null: rollout off or a failed read) nothing changes. Units of a model with no switch are never touched.
 */
export function applyEnabledMachines<R extends Pointer, S extends Pointer, C extends Pointer>(input: {
  settings: StudioMachineSettings | null;
  creating: boolean;
  devices: StudioDevice[];
  legacyOffered: boolean;
  remembered: R;
  suggestedMachine: S;
  clientLastMachine: C;
  /** The units the picker will actually offer (live, active profile, published version). The default is resolved from these only. */
  isSelectable: (d: StudioDevice) => boolean;
}): { devices: StudioDevice[]; legacyOffered: boolean; remembered: R | null; suggestedMachine: S | null; clientLastMachine: C | null; defaultMachine: Preselect } {
  const { settings } = input;
  if (!settings || !input.creating) {
    return { devices: input.devices, legacyOffered: input.legacyOffered, remembered: input.remembered, suggestedMachine: input.suggestedMachine, clientLastMachine: input.clientLastMachine, defaultMachine: null };
  }
  const on = new Set<string>(settings.enabled);
  const off = new Set(input.devices.filter((d) => SWITCHED.has(d.profileId) && !on.has(d.profileId)).map((d) => d.deviceId));
  const devices = input.devices.filter((d) => !off.has(d.deviceId));
  const legacyOffered = input.legacyOffered && on.has(XCELL_PUR_PROFILE_ID);
  const clear = <V extends Pointer>(v: V): V | null => (v !== null && v.deviceId !== null && off.has(v.deviceId) ? null : v);
  let defaultMachine: Preselect = null;
  if (settings.defaultModel === XCELL_PUR_PROFILE_ID) {
    if (legacyOffered) defaultMachine = { kind: "legacy" };
  } else {
    const unit = devices
      .filter((d) => d.profileId === settings.defaultModel && d.retiredAt === null && d.isUnspecified !== true && input.isSelectable(d))
      .sort((a, b) => a.deviceId.localeCompare(b.deviceId))[0];
    if (unit) defaultMachine = { kind: "native", deviceId: unit.deviceId };
  }
  return { devices, legacyOffered, remembered: clear(input.remembered), suggestedMachine: clear(input.suggestedMachine), clientLastMachine: clear(input.clientLastMachine), defaultMachine };
}
