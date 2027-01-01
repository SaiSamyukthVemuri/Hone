import type { Preselect } from "@/lib/machines/preselect";
import { isRegisteredUnit, type StudioDevice } from "@/lib/machines/selection";
import { STUDIO_MACHINE_MODELS, type StudioMachineSettings } from "@/lib/machines/studio-machine-settings";
import { LEGACY_MACHINE_PROFILE_ID } from "@/lib/machines/legacy-machine";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";

const SWITCHED: ReadonlySet<string> = new Set(STUDIO_MACHINE_MODELS.map((m) => m.modelId));
type Pointer = { deviceId: string | null } | null;

// Constraint: there is no generic xCell, so "used" (charted on, never registered) is an Apilus xCell Pur.
// Constraint: "removed" is a retired Pur, or a retired only machine in a studio that never used an xCell.
export type XcellStanding = "owned" | "used" | "removed" | "none" | "unknown";

export function hasRegisteredUnit(devices: readonly StudioDevice[]): boolean {
  return devices.some((d) => d.retiredAt === null && isRegisteredUnit(d));
}

// Constraint: a studio has an xCell unless it has or retired other machines only. Null: not readable.
export function studioHasXcell(xcell: XcellStanding, devices: readonly StudioDevice[]): boolean | null {
  if (xcell === "owned" || xcell === "used") return true;
  if (xcell === "removed") return false;
  if (xcell === "unknown") return null;
  return !hasRegisteredUnit(devices);
}

function newAreaMachine(input: {
  defaultModel: string | null;
  devices: StudioDevice[];
  legacyOffered: boolean;
  xcell: XcellStanding;
  mostlyOnXcell: boolean;
  xcellOn: boolean;
  isSelectable: (d: StudioDevice) => boolean;
}): { machine: Preselect; manualOnly: boolean } {
  const { legacyOffered, xcell, defaultModel } = input;
  const otherDefault = defaultModel !== null && defaultModel !== XCELL_PUR_PROFILE_ID;
  // Constraint: an owner's other default never gives way to an xCell the studio shows no sign of.
  const hasXcell = otherDefault && xcell === "none" ? false : otherDefault && xcell === "unknown" ? null : studioHasXcell(xcell, input.devices);
  const units = input.devices.filter((d) => d.retiredAt === null && isRegisteredUnit(d) && input.isSelectable(d) && !(legacyOffered && d.profileId === XCELL_PUR_PROFILE_ID));
  if (otherDefault) {
    const matching = units.filter((d) => d.profileId === defaultModel);
    if (matching.length === 1) return { machine: { kind: "native", deviceId: matching[0]!.deviceId }, manualOnly: false };
  }
  // Constraint: every studio stores the xCell as default, so beside another machine that is no choice.
  const xcellIsDefault = defaultModel === XCELL_PUR_PROFILE_ID && (xcell !== "owned" || units.length === 0 || input.mostlyOnXcell);
  if (xcellIsDefault && legacyOffered && hasXcell) return { machine: { kind: "legacy" }, manualOnly: false };
  const xcellHidden = input.xcellOn && hasXcell !== false && !legacyOffered && !units.some((d) => d.profileId === XCELL_PUR_PROFILE_ID);
  if (xcellHidden || hasXcell === null) return { machine: null, manualOnly: xcellHidden };
  const eligible: Preselect[] = units.map((d) => ({ kind: "native", deviceId: d.deviceId }));
  if (legacyOffered && hasXcell) eligible.push({ kind: "legacy" });
  // Constraint: Settings never turned on a model that has no switch, so an area does not start on one.
  const startable = units.every((d) => SWITCHED.has(d.profileId));
  return { machine: eligible.length === 1 && startable ? eligible[0]! : null, manualOnly: false };
}

export function enabledUnits(devices: StudioDevice[], settings: StudioMachineSettings | null): StudioDevice[] {
  return settings ? devices.filter((d) => !SWITCHED.has(d.profileId) || settings.enabled.some((id) => id === d.profileId)) : devices;
}

export function applyEnabledMachines<R extends Pointer, S extends Pointer, C extends Pointer>(input: {
  settings: StudioMachineSettings | null;
  creating: boolean;
  devices: StudioDevice[];
  legacyOffered: boolean;
  xcell: XcellStanding;
  mostlyOnXcell: boolean;
  unreadable: boolean;
  remembered: R;
  suggestedMachine: S;
  clientLastMachine: C;
  isSelectable: (d: StudioDevice) => boolean;
}): { devices: StudioDevice[]; legacyOffered: boolean; remembered: R | null; suggestedMachine: S | null; clientLastMachine: C | null; defaultMachine: Preselect; manualOnly: boolean } {
  const { settings, devices: allDevices, xcell, mostlyOnXcell, isSelectable } = input;
  const unchanged = { devices: allDevices, legacyOffered: input.legacyOffered, remembered: input.remembered, suggestedMachine: input.suggestedMachine, clientLastMachine: input.clientLastMachine };
  if (!input.creating) return { ...unchanged, defaultMachine: null, manualOnly: false };
  if (input.unreadable) return { ...unchanged, remembered: null, clientLastMachine: null, defaultMachine: null, manualOnly: true };
  if (!settings) {
    const start = newAreaMachine({ defaultModel: null, devices: allDevices, legacyOffered: input.legacyOffered, xcell, mostlyOnXcell, xcellOn: true, isSelectable });
    return { ...unchanged, defaultMachine: start.machine, manualOnly: start.manualOnly };
  }
  const on = new Set<string>(settings.enabled);
  const devices = enabledUnits(allDevices, settings);
  const off = new Set(allDevices.filter((d) => !devices.includes(d)).map((d) => d.deviceId));
  const legacyOffered = input.legacyOffered && on.has(XCELL_PUR_PROFILE_ID);
  const clear = <V extends Pointer>(v: V): V | null => (v !== null && v.deviceId !== null && off.has(v.deviceId) ? null : v);
  const start = newAreaMachine({ defaultModel: settings.defaultModel, devices, legacyOffered, xcell, mostlyOnXcell, xcellOn: on.has(XCELL_PUR_PROFILE_ID), isSelectable });
  return { devices, legacyOffered, remembered: clear(input.remembered), suggestedMachine: clear(input.suggestedMachine), clientLastMachine: clear(input.clientLastMachine), defaultMachine: start.machine, manualOnly: start.manualOnly };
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

export const NO_MACHINE_READY = "This studio has no machine ready for charting yet.";

export function machinePickerHint(input: { selectableCount: number; chosen: boolean; singleText: string | null; inventoryReason: string | null; legacyOffered: boolean }): string | undefined {
  if (input.legacyOffered || input.singleText !== null || input.selectableCount > 0 || input.chosen) return undefined;
  return input.inventoryReason ?? NO_MACHINE_READY;
}
