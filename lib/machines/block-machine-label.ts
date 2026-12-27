import { machineModelLabel, shownUnitName } from "./display-name";
import { selectableDevices, type SelectionScope, type StudioDevice } from "./selection";
import type { MachineProfile } from "./profile-contract";

export function savedBlockMachineLabel(
  block: { studio_machine_id: string | null; machine_profile_id: string | null },
  ctx: {
    scope: SelectionScope | null;
    devices: readonly StudioDevice[];
    catalogue: readonly MachineProfile[];
    legacyMachine: { label: string } | null;
    unitNames?: Readonly<Record<string, string>>;
  },
): string | null {
  if (block.studio_machine_id) {
    const live = ctx.scope ? selectableDevices(ctx.scope, [...ctx.devices], [...ctx.catalogue]).find((s) => s.device.deviceId === block.studio_machine_id) : undefined;
    if (live) return machineModelLabel(live.profile);
    const placeholder = ctx.devices.find((d) => d.deviceId === block.studio_machine_id && d.isUnspecified);
    if (placeholder) return shownUnitName(placeholder.displayName, placeholder.profileId);
    return `${ctx.unitNames?.[block.studio_machine_id] ?? "Saved machine"} (no longer available)`;
  }
  if (block.machine_profile_id && ctx.legacyMachine) return ctx.legacyMachine.label;
  return null;
}
