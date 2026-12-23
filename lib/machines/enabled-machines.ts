import type { Preselect } from "@/lib/machines/preselect";
import { isRegisteredUnit, type StudioDevice } from "@/lib/machines/selection";
import { STUDIO_MACHINE_MODELS, type StudioMachineSettings } from "@/lib/machines/studio-machine-settings";
import { LEGACY_MACHINE_PROFILE_ID } from "@/lib/machines/legacy-machine";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";

const SWITCHED: ReadonlySet<string> = new Set(STUDIO_MACHINE_MODELS.map((m) => m.modelId));
type Pointer = { deviceId: string | null } | null;

// Constraint: "owned" is a live registered xCell unit; "used" is a saved area naming xCell, no unit ever.
export type XcellStanding = "owned" | "used" | "none" | "unknown";

// Constraint: a unit counts even when it is switched off or on an older contract version.
export function hasRegisteredUnit(devices: readonly StudioDevice[]): boolean {
  return devices.some((d) => d.retiredAt === null && isRegisteredUnit(d));
}

// Constraint: areas were once wrongly started, and saved, on xCell, so they prove nothing beside a registered unit.
export function xcellStandingBeside(xcell: XcellStanding, devices: readonly StudioDevice[]): XcellStanding {
  return xcell !== "owned" && hasRegisteredUnit(devices) ? "none" : xcell;
}

// Constraint: every studio is seeded with xCell on and default, so neither shows that an owner chose it.
function newAreaMachine(input: {
  defaultModel: string | null;
  devices: StudioDevice[];
  legacyOffered: boolean;
  xcell: XcellStanding;
  xcellOn: boolean;
  isSelectable: (d: StudioDevice) => boolean;
}): { machine: Preselect; manualOnly: boolean } {
  const { legacyOffered, xcell } = input;
  const units = input.devices.filter((d) => d.retiredAt === null && isRegisteredUnit(d) && input.isSelectable(d) && !(legacyOffered && d.profileId === XCELL_PUR_PROFILE_ID));
  const xcellHidden = input.xcellOn && xcell !== "none" && !legacyOffered && !units.some((d) => d.profileId === XCELL_PUR_PROFILE_ID);
  if (input.defaultModel === XCELL_PUR_PROFILE_ID) {
    if (legacyOffered && xcell === "owned") return { machine: { kind: "legacy" }, manualOnly: false };
  } else {
    const matching = units.filter((d) => d.profileId === input.defaultModel);
    if (matching.length === 1) return { machine: { kind: "native", deviceId: matching[0]!.deviceId }, manualOnly: false };
  }
  if (xcellHidden || xcell === "unknown") return { machine: null, manualOnly: xcellHidden };
  const eligible: Preselect[] = units.map((d) => ({ kind: "native", deviceId: d.deviceId }));
  if (legacyOffered && xcell !== "none") eligible.push({ kind: "legacy" });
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
  unreadable: boolean;
  remembered: R;
  suggestedMachine: S;
  clientLastMachine: C;
  isSelectable: (d: StudioDevice) => boolean;
}): { devices: StudioDevice[]; legacyOffered: boolean; remembered: R | null; suggestedMachine: S | null; clientLastMachine: C | null; defaultMachine: Preselect; manualOnly: boolean } {
  const { settings, devices: allDevices, isSelectable } = input;
  const xcell = xcellStandingBeside(input.xcell, allDevices);
  const unchanged = { devices: allDevices, legacyOffered: input.legacyOffered, remembered: input.remembered, suggestedMachine: input.suggestedMachine, clientLastMachine: input.clientLastMachine };
  if (!input.creating) return { ...unchanged, defaultMachine: null, manualOnly: false };
  if (input.unreadable) return { ...unchanged, remembered: null, clientLastMachine: null, defaultMachine: null, manualOnly: true };
  if (!settings) {
    const start = newAreaMachine({ defaultModel: null, devices: allDevices, legacyOffered: input.legacyOffered, xcell, xcellOn: true, isSelectable });
    return { ...unchanged, defaultMachine: start.machine, manualOnly: start.manualOnly };
  }
  const on = new Set<string>(settings.enabled);
  const devices = enabledUnits(allDevices, settings);
  const off = new Set(allDevices.filter((d) => !devices.includes(d)).map((d) => d.deviceId));
  const legacyOffered = input.legacyOffered && on.has(XCELL_PUR_PROFILE_ID);
  const clear = <V extends Pointer>(v: V): V | null => (v !== null && v.deviceId !== null && off.has(v.deviceId) ? null : v);
  const start = newAreaMachine({ defaultModel: settings.defaultModel, devices, legacyOffered, xcell, xcellOn: on.has(XCELL_PUR_PROFILE_ID), isSelectable });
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

export function machinePickerHint(input: { selectableCount: number; chosen: boolean; singleText: string | null; inventoryReason: string | null }): string | undefined {
  if (input.singleText !== null || input.selectableCount > 0 || input.chosen) return undefined;
  return input.inventoryReason ?? "No verified machine is available for this studio yet.";
}
