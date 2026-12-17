import { XCELL_PUR_PROFILE_ID } from "./xcell-pur";

export function pickerUnits<T extends { device: { deviceId: string; profileId: string } }>(
  selectable: readonly T[],
  o: { legacyOffered: boolean; xcellRouted: boolean; currentDeviceId: string | null },
): T[] {
  return selectable.filter(
    ({ device }) => !(o.legacyOffered && device.profileId === XCELL_PUR_PROFILE_ID && (o.xcellRouted || device.deviceId !== o.currentDeviceId)),
  );
}
