import type { MachineProfile } from "./profile-contract";
import { XCELL_PUR_PROFILE_ID } from "./xcell-pur";

export const XCELL_ONE_CHOICE_LABEL = "Dectro xCell";

type Named = Pick<MachineProfile, "profileId" | "manufacturer" | "model" | "variant">;

export function machineModelLabel(p: Named): string {
  if (p.profileId === XCELL_PUR_PROFILE_ID) return XCELL_ONE_CHOICE_LABEL;
  return `${p.manufacturer} ${p.model}${p.variant ? ` (${p.variant})` : ""}`;
}

export function registrableProfiles<T extends Pick<MachineProfile, "profileId">>(
  profiles: readonly T[],
  liveUnits: ReadonlyArray<{ profileId: string }>,
  xcellAllowed: boolean,
): T[] {
  const hasXcellUnit = liveUnits.some((u) => u.profileId === XCELL_PUR_PROFILE_ID);
  return profiles.filter((p) => !(p.profileId === XCELL_PUR_PROFILE_ID && (hasXcellUnit || !xcellAllowed)));
}
