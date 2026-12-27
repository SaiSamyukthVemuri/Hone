import { currentProfile, type MachineProfile } from "./profile-contract";
import { XCELL_PUR_PROFILE_ID } from "./xcell-pur";
import type { StudioDevice } from "./selection";
import { unspecifiedDeviceFor } from "./unspecified-machine";

export type XcellMultiplexRoute = { deviceId: string; modeKey: "multiplex"; unspecified: boolean };

export const XCELL_MULTIPLEX_MODE_KEY = "multiplex" as const;

export function xcellMultiplexRoute(input: {
  legacyOffered: boolean;
  registeredUnitAllowed: boolean;
  catalogue: readonly MachineProfile[];
  devices: readonly StudioDevice[];
  unspecifiedUnits: readonly StudioDevice[];
  studioId: string;
  savedUnitId?: string | null;
  publishedModes: readonly string[] | null;
  preferredUnitIds?: readonly (string | null)[];
}): XcellMultiplexRoute | null {
  if (input.publishedModes === null) return null;
  const profile = currentProfile(input.catalogue, XCELL_PUR_PROFILE_ID);
  if (!profile || profile.availability !== "active") return null;
  if (!profile.modes.some((m) => m.key === XCELL_MULTIPLEX_MODE_KEY && m.availability === "active")) return null;
  if (!input.publishedModes.includes(XCELL_MULTIPLEX_MODE_KEY)) return null;
  const saved = input.savedUnitId ? input.unspecifiedUnits.find((u) => u.deviceId === input.savedUnitId && u.profileVersion === profile.version) : undefined;
  if (saved) return { deviceId: saved.deviceId, modeKey: XCELL_MULTIPLEX_MODE_KEY, unspecified: true };
  if (input.legacyOffered && input.registeredUnitAllowed) {
    const live = input.devices
      .filter((d) => d.isUnspecified !== true && d.profileId === profile.profileId && d.profileVersion === profile.version && d.retiredAt === null)
      .sort((a, b) => a.deviceId.localeCompare(b.deviceId));
    const preferred = (input.preferredUnitIds ?? []).find((id) => live.some((d) => d.deviceId === id));
    const unit = live.find((d) => d.deviceId === preferred) ?? live[0];
    if (unit) return { deviceId: unit.deviceId, modeKey: XCELL_MULTIPLEX_MODE_KEY, unspecified: false };
  }
  const placeholder = unspecifiedDeviceFor(input.studioId, profile.version, input.unspecifiedUnits);
  return { deviceId: placeholder.deviceId, modeKey: XCELL_MULTIPLEX_MODE_KEY, unspecified: true };
}

export type XcellModelSwitch = { available: false } | { available: true; enabled: boolean };

export function resolveXcellMultiplexOffer(input: {
  switchState: XcellModelSwitch;
  clientLastUnitId: string | null;
  designatedUnitIds?: readonly (string | null)[];
  route: Omit<Parameters<typeof xcellMultiplexRoute>[0], "preferredUnitIds">;
}): XcellMultiplexRoute | null {
  const sw = input.switchState;
  const designated = input.designatedUnitIds ?? [];
  if (!sw.available) return xcellMultiplexRoute({ ...input.route, preferredUnitIds: designated });
  if (!sw.enabled) return xcellMultiplexRoute({ ...input.route, registeredUnitAllowed: false });
  return xcellMultiplexRoute({ ...input.route, preferredUnitIds: [...designated, input.clientLastUnitId] });
}
