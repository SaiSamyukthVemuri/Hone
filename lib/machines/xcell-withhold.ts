import type { StudioDevice } from "@/lib/machines/selection";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";

type Pointer = { deviceId: string | null } | null;

export type RolloutState = "available" | "off" | "unavailable";

export function withholdXcellUnits<R extends Pointer, S extends Pointer, T extends Pointer, C extends Pointer>(input: {
  rollout: RolloutState;
  devices: StudioDevice[];
  remembered: R;
  suggestedMachine: S;
  restoredSelection: T;
  clientLastMachine: C;
}): { devices: StudioDevice[]; remembered: R | null; suggestedMachine: S | null; restoredSelection: T | null; clientLastMachine: C | null } {
  if (input.rollout === "available") return input;
  const units = new Set(input.devices.filter((d) => d.profileId === XCELL_PUR_PROFILE_ID).map((d) => d.deviceId));
  const keep = <V extends Pointer>(v: V): V | null => (v !== null && v.deviceId !== null && units.has(v.deviceId) ? null : v);
  const unavailable = input.rollout === "unavailable";
  return {
    devices: input.devices.filter((d) => !units.has(d.deviceId)),
    remembered: keep(input.remembered),
    suggestedMachine: keep(input.suggestedMachine),
    restoredSelection: unavailable ? keep(input.restoredSelection) : input.restoredSelection,
    clientLastMachine: keep(input.clientLastMachine),
  };
}
