import type { Preselect } from "@/lib/machines/preselect";
import type { StudioDevice } from "@/lib/machines/selection";
import { STUDIO_MACHINE_MODELS, type StudioMachineSettings } from "@/lib/machines/studio-machine-settings";
import { LEGACY_MACHINE_PROFILE_ID } from "@/lib/machines/legacy-machine";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";

const SWITCHED: ReadonlySet<string> = new Set(STUDIO_MACHINE_MODELS.map((m) => m.modelId));
type Pointer = { deviceId: string | null } | null;

export function applyEnabledMachines<R extends Pointer, S extends Pointer, C extends Pointer>(input: {
  settings: StudioMachineSettings | null;
  creating: boolean;
  devices: StudioDevice[];
  legacyOffered: boolean;
  remembered: R;
  suggestedMachine: S;
  clientLastMachine: C;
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

export function singleMachineText(input: {
  switchesOn: boolean;
  creating: boolean;
  options: ReadonlyArray<{ value: string; label: string }>;
  value: string;
}): string | null {
  if (!input.switchesOn || !input.creating || input.options.length !== 1) return null;
  const only = input.options[0]!;
  return input.value !== "" && only.value === input.value ? only.label : null;
}

type RecordedMachine = { machine_profile_id: string | null; mode?: string | null; apilus_modality?: string | null; studio_machine_id?: string | null };

function switchFor(block: RecordedMachine): string | null {
  const id = block.machine_profile_id;
  if (id === LEGACY_MACHINE_PROFILE_ID) return XCELL_PUR_PROFILE_ID;
  if (id === null) return (block.mode || block.apilus_modality) && !block.studio_machine_id ? XCELL_PUR_PROFILE_ID : null;
  return SWITCHED.has(id) ? id : null;
}

export function disabledInSettings(block: RecordedMachine, settings: StudioMachineSettings | null): boolean {
  const model = switchFor(block);
  if (!settings || model === null) return false;
  return !settings.enabled.includes(model as StudioMachineSettings["enabled"][number]);
}

export function machinePickerHint(input: { selectableCount: number; chosen: boolean; singleText: string | null; inventoryReason: string | null }): string | undefined {
  if (input.singleText !== null || input.selectableCount > 0 || input.chosen) return undefined;
  return input.inventoryReason ?? "No verified machine is available for this studio yet.";
}
