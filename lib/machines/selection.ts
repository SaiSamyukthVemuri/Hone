import { machineModelLabel } from "./display-name";
import {
  activeModes,
  type MachineMode,
  type MachineProfile,
} from "./profile-contract";
import { MACHINE_CATALOGUE, profileById } from "./catalogue";

export type SelectionScope = {
  studioId: string;
  practitionerId: string;
};

export function selectionKey(scope: SelectionScope): string {
  return `${scope.studioId}:${scope.practitionerId}`;
}

export type StudioDevice = {
  deviceId: string;
  studioId: string;
  profileId: string;
  profileVersion: number;
  displayName: string;
  installedOptions: string[];
  retiredAt: string | null;
  isUnspecified?: boolean;
};

export function isRegisteredUnit(d: Pick<StudioDevice, "isUnspecified">): boolean {
  return d.isUnspecified !== true;
}

export type StoredSelection = {
  deviceId: string;
  modeKey: string | null;
};

export type SelectionStore = {
  read(scope: SelectionScope): Promise<StoredSelection | null>;
  write(scope: SelectionScope, selection: StoredSelection | null): Promise<void>;
};

export type ResolvedSelection =
  | { state: "none" }
  /** Usable: an available device on an offered profile. */
  | {
      state: "ready";
      device: StudioDevice;
      profile: MachineProfile;
      mode: MachineMode | null;
    }
  /**
   * The remembered device is gone or retired. The UI must SAY so and require a
   * replacement; it must not fall through to another machine.
   */
  | { state: "unavailable"; deviceId: string; reason: string }
  /**
   * The device exists but its profile is not offered — evidence is incomplete
   * for that exact model, or the catalogue retired it to legacy-only.
   */
  | {
      state: "not-verified";
      device: StudioDevice;
      profile: MachineProfile | null;
      reason: string;
    };

export function supportedModes(
  device: StudioDevice,
  profile: MachineProfile,
): MachineMode[] {
  return activeModes(profile).filter(
    (m) =>
      !m.requiresInstalledOption ||
      device.installedOptions.includes(m.requiresInstalledOption),
  );
}

export async function resolveSelection(
  scope: SelectionScope,
  devices: readonly StudioDevice[],
  store: SelectionStore,
  catalogue: readonly MachineProfile[] = MACHINE_CATALOGUE,
): Promise<ResolvedSelection> {
  const stored = await store.read(scope);
  if (!stored) return { state: "none" };

  const device = devices.find(
    (d) => d.deviceId === stored.deviceId && d.studioId === scope.studioId,
  );
  if (!device) {
    return {
      state: "unavailable",
      deviceId: stored.deviceId,
      reason:
        "That machine is no longer registered to this studio. Choose a replacement — nothing is selected for you.",
    };
  }
  if (device.retiredAt) {
    return {
      state: "unavailable",
      deviceId: device.deviceId,
      reason: `${device.displayName} was taken out of service. Choose a replacement — nothing is selected for you.`,
    };
  }

  const profile = profileById(device.profileId, catalogue);
  if (!profile) {
    return {
      state: "not-verified",
      device,
      profile: null,
      reason: `${device.displayName} points at an unknown profile '${device.profileId}'. An unsupported device is never offered as a verified named profile.`,
    };
  }
  if (profile.availability !== "active") {
    return {
      state: "not-verified",
      device,
      profile,
      reason:
        profile.availabilityReason ??
        `${machineModelLabel(profile)} is not offered for new capture.`,
    };
  }
  if (device.profileVersion !== profile.version) {
    return {
      state: "not-verified",
      device,
      profile,
      reason: `${device.displayName} was registered against contract version ${device.profileVersion}; the catalogue is at ${profile.version}. Re-confirm the machine's fields before charting — historical readings keep their own version.`,
    };
  }

  const mode =
    stored.modeKey == null
      ? null
      : (activeModes(profile).find((m) => m.key === stored.modeKey) ?? null);

  return { state: "ready", device, profile, mode };
}

export type SelectOutcome =
  | { ok: true; selection: StoredSelection }
  | {
      ok: false;
      code:
        | "unknown_device"
        | "cross_studio_device"
        | "device_retired"
        | "unknown_profile"
        | "profile_not_offered"
        | "stale_profile_version"
        | "unknown_mode"
        | "mode_requires_installed_option";
      message: string;
    };

export function checkDeviceChoice(
  scope: SelectionScope,
  deviceId: string,
  modeKey: string | null,
  devices: readonly StudioDevice[],
  catalogue: readonly MachineProfile[] = MACHINE_CATALOGUE,
): SelectOutcome {
  const device = devices.find((d) => d.deviceId === deviceId);
  if (!device) {
    return { ok: false, code: "unknown_device", message: `No device '${deviceId}'.` };
  }
  if (device.studioId !== scope.studioId) {
    return {
      ok: false,
      code: "cross_studio_device",
      message:
        "That machine belongs to another studio. A remembered choice never crosses studios.",
    };
  }
  if (device.retiredAt) {
    return {
      ok: false,
      code: "device_retired",
      message: `${device.displayName} is out of service.`,
    };
  }

  const profile = profileById(device.profileId, catalogue);
  if (!profile) {
    return {
      ok: false,
      code: "unknown_profile",
      message: `Unknown profile '${device.profileId}'.`,
    };
  }
  if (profile.availability !== "active") {
    return {
      ok: false,
      code: "profile_not_offered",
      message:
        profile.availabilityReason ??
        `${machineModelLabel(profile)} is not offered for new capture.`,
    };
  }
  if (device.profileVersion !== profile.version) {
    return {
      ok: false,
      code: "stale_profile_version",
      message: `Device registered against version ${device.profileVersion}; catalogue is at ${profile.version}.`,
    };
  }

  if (modeKey != null) {
    const mode = activeModes(profile).find((m) => m.key === modeKey);
    if (!mode) {
      return {
        ok: false,
        code: "unknown_mode",
        message: `'${profile.model}' does not offer mode '${modeKey}'. Modes are per exact model and never inherited from the family.`,
      };
    }
    if (
      mode.requiresInstalledOption &&
      !device.installedOptions.includes(mode.requiresInstalledOption)
    ) {
      return {
        ok: false,
        code: "mode_requires_installed_option",
        message: `${device.displayName} does not have the '${mode.requiresInstalledOption}' option installed.`,
      };
    }
  }

  const selection: StoredSelection = { deviceId, modeKey };
  return { ok: true, selection };
}

export async function selectDevice(
  scope: SelectionScope,
  deviceId: string,
  modeKey: string | null,
  devices: readonly StudioDevice[],
  store: SelectionStore,
  catalogue: readonly MachineProfile[] = MACHINE_CATALOGUE,
): Promise<SelectOutcome> {
  const checked = checkDeviceChoice(scope, deviceId, modeKey, devices, catalogue);
  if (!checked.ok) return checked;
  await store.write(scope, checked.selection);
  return checked;
}

export async function clearSelection(
  scope: SelectionScope,
  store: SelectionStore,
): Promise<void> {
  await store.write(scope, null);
}

export function selectableDevices(
  scope: SelectionScope,
  devices: readonly StudioDevice[],
  catalogue: readonly MachineProfile[] = MACHINE_CATALOGUE,
): Array<{ device: StudioDevice; profile: MachineProfile }> {
  return devices.flatMap((device) => {
    if (device.studioId !== scope.studioId || device.retiredAt) return [];
    if (!isRegisteredUnit(device)) return [];
    const profile = profileById(device.profileId, catalogue);
    if (!profile || profile.availability !== "active") return [];
    if (device.profileVersion !== profile.version) return [];
    return [{ device, profile }];
  });
}
