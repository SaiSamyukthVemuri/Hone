import { pickerUnits } from "./picker-entries";
import type { MachineProfile } from "./profile-contract";
import type { StudioDevice } from "./selection";

export type Preselect = { kind: "native"; deviceId: string } | { kind: "legacy" } | null;

export function preselectOnlyChoice(
  selectable: ReadonlyArray<{ device: Pick<StudioDevice, "deviceId" | "profileId">; profile: Pick<MachineProfile, "profileId"> }>,
  legacyOffered: boolean,
  xcellRouted = false,
): Preselect {
  const natives = pickerUnits(selectable, { legacyOffered, xcellRouted, currentDeviceId: null });
  const total = natives.length + (legacyOffered ? 1 : 0);
  if (total !== 1) return null;
  // Constraint: being the only entry does not show the studio has an xCell; the server decides that.
  if (legacyOffered) return null;
  return { kind: "native", deviceId: natives[0].device.deviceId };
}

export function newAreaPreselect(studioDefault: Preselect, sole: Preselect): Preselect {
  return studioDefault ?? sole;
}
