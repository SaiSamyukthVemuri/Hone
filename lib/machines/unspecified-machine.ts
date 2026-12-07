import type { MachineDb, MachineOutcome } from "./machine-queries";
import type { StudioDevice } from "./selection";
import { XCELL_PUR_PROFILE_ID } from "./xcell-pur";

export const UNSPECIFIED_MACHINE_LABEL = "Machine not specified";

export const UNSPECIFIED_DEVICE_ID = "unspecified:xcell-pur";

export function isUnspecifiedDeviceId(id: string | null | undefined): boolean {
  return id === UNSPECIFIED_DEVICE_ID;
}

type Row = { id: string; studio_id: string; machine_profile_id: string; machine_profile_version: number; display_name: string };

export async function listUnspecifiedMachines(db: MachineDb, studioId: string): Promise<MachineOutcome<StudioDevice[]>> {
  let data: unknown;
  try {
    const out = await db
      .from("studio_machines")
      .select("id, studio_id, machine_profile_id, machine_profile_version, display_name")
      .eq("studio_id", studioId)
      .eq("is_unspecified", true)
      .eq("machine_profile_id", XCELL_PUR_PROFILE_ID)
      .limit(50);
    if (out.error) return { ok: false, error: "Could not read the machine record." };
    data = out.data;
  } catch {
    return { ok: false, error: "Could not read the machine record." };
  }
  return {
    ok: true,
    value: ((data ?? []) as Row[]).map((r) => ({
      deviceId: r.id,
      studioId: r.studio_id,
      profileId: r.machine_profile_id,
      profileVersion: r.machine_profile_version,
      displayName: UNSPECIFIED_MACHINE_LABEL,
      installedOptions: [],
      retiredAt: null,
      isUnspecified: true,
    })),
  };
}

export function unspecifiedDeviceFor(studioId: string, profileVersion: number, existing: readonly StudioDevice[]): StudioDevice {
  const hit = existing.find((d) => d.profileVersion === profileVersion);
  if (hit) return hit;
  return {
    deviceId: UNSPECIFIED_DEVICE_ID,
    studioId,
    profileId: XCELL_PUR_PROFILE_ID,
    profileVersion,
    displayName: UNSPECIFIED_MACHINE_LABEL,
    installedOptions: [],
    retiredAt: null,
    isUnspecified: true,
  };
}

export async function ensureUnspecifiedMachine(db: MachineDb, studioId: string): Promise<MachineOutcome<string>> {
  const { data, error } = await db.rpc("ensure_unspecified_machine", { p_studio_id: studioId });
  if (error || typeof data !== "string" || data.trim() === "") return { ok: false, error: "MultiPlex could not be recorded right now. Nothing was saved." };
  return { ok: true, value: data };
}

export async function resolveUnspecifiedDeviceId(db: MachineDb, studioId: string, deviceId: string | null): Promise<MachineOutcome<string | null>> {
  if (!isUnspecifiedDeviceId(deviceId)) return { ok: true, value: deviceId };
  return ensureUnspecifiedMachine(db, studioId);
}
