import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";
import { LEGACY_MACHINE_PROFILE_ID } from "@/lib/machines/legacy-machine";
import type { MachineDb } from "@/lib/machines/machine-queries";
import { catalogueForRuntime } from "@/lib/machines/synthetic-profile";
import { checkDeviceChoice, type SelectionScope } from "@/lib/machines/selection";
import { listStudioDevices } from "@/lib/machines/studio-devices";
import { listUnspecifiedMachines } from "@/lib/machines/unspecified-machine";

const UNREADABLE_INVENTORY =
  "We could not check that machine choice just now. Try again in a moment; nothing has been lost.";

export const MACHINE_MODE_NOT_OFFERED =
  "That machine does not offer that mode. Choose the machine and mode again. Nothing was saved.";

export function machineChoiceRefusal(code: string, message: string): string {
  if (code === "mode_requires_installed_option" || code === "device_retired" || code === "profile_not_offered") {
    return `${message} Nothing was saved.`;
  }
  if (code === "unknown_mode") return MACHINE_MODE_NOT_OFFERED;
  return "That machine could not be used for this area. Choose it again. Nothing was saved.";
}

export type IdentityChoice = { deviceId: string | null; modeKey: string | null; profileId: string | null };
export type IdentityRefusalReason = "contract" | "availability" | "unreadable";
export type IdentityCheck = { ok: true; unitProfileId: string | null } | { ok: false; error: string; reason: IdentityRefusalReason };

export async function checkIdentityChoice(
  db: MachineDb,
  scope: SelectionScope,
  choice: IdentityChoice,
  opts: { allowUnspecified?: boolean } = {},
): Promise<IdentityCheck> {
  if (choice.deviceId === null) {
    if (choice.profileId !== LEGACY_MACHINE_PROFILE_ID) {
      return { ok: false, error: "That machine could not be checked.", reason: "contract" };
    }
    if (choice.modeKey !== null) return { ok: false, error: MACHINE_MODE_NOT_OFFERED, reason: "contract" };
    return { ok: true, unitProfileId: null };
  }
  let devices: Awaited<ReturnType<typeof listStudioDevices>>["devices"];
  let inventorySource: string | undefined;
  try {
    const inventory = await listStudioDevices(db, scope.studioId);
    devices = inventory.devices;
    inventorySource = inventory.source;
    if (opts.allowUnspecified) {
      const placeholders = await listUnspecifiedMachines(db, scope.studioId);
      if (placeholders.ok) devices = [...devices, ...placeholders.value];
    }
  } catch {
    return { ok: false, error: UNREADABLE_INVENTORY, reason: "unreadable" };
  }
  if (devices.length === 0 && inventorySource === "unreadable") {
    return { ok: false, error: UNREADABLE_INVENTORY, reason: "unreadable" };
  }
  const checked = checkDeviceChoice(scope, choice.deviceId, choice.modeKey, devices, catalogueForRuntime(process.env, scope.studioId));
  if (!checked.ok) {
    const availability =
      checked.code === "device_retired" || checked.code === "unknown_device" || checked.code === "cross_studio_device";
    return {
      ok: false,
      error: machineChoiceRefusal(checked.code, checked.message),
      reason: availability ? "availability" : "contract",
    };
  }
  const unit = devices.find((d) => d.deviceId === choice.deviceId);
  if (choice.profileId !== null && unit && choice.profileId !== unit.profileId) {
    return { ok: false, error: MACHINE_MODE_NOT_OFFERED, reason: "contract" };
  }
  return { ok: true, unitProfileId: unit?.profileId ?? null };
}

export async function storedIdentityMatches(
  db: MachineDb,
  where: { blockId: string; sessionId: string },
  choice: IdentityChoice,
): Promise<boolean> {
  try {
    const { data, error } = await db
      .from("session_blocks")
      .select("machine_profile_id, studio_machine_id, machine_mode_key")
      .eq("id", where.blockId)
      .eq("session_id", where.sessionId)
      .limit(1);
    if (error || !Array.isArray(data) || data.length !== 1) return false;
    const row = data[0] as { machine_profile_id?: unknown; studio_machine_id?: unknown; machine_mode_key?: unknown };
    const norm = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
    const unitMatches = norm(row.studio_machine_id) === choice.deviceId;
    const modeMatches = norm(row.machine_mode_key) === (choice.modeKey === null ? null : choice.modeKey.trim() || null);
    const profileMatches = choice.deviceId === null
      ? norm(row.machine_profile_id) === choice.profileId
      : choice.profileId === null || norm(row.machine_profile_id) === choice.profileId;
    return choice.deviceId !== null || choice.profileId !== null ? unitMatches && modeMatches && profileMatches : false;
  } catch {
    return false;
  }
}

export async function blockStoredUnitId(db: MachineDb, blockId: string, sessionId: string): Promise<string | null> {
  try {
    const blk = await db.from("session_blocks").select("studio_machine_id").eq("id", blockId).eq("session_id", sessionId).limit(1);
    if (blk.error || !Array.isArray(blk.data) || blk.data.length !== 1) return null;
    const v = (blk.data[0] as { studio_machine_id?: unknown }).studio_machine_id;
    return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
  } catch {
    return null;
  }
}

export async function blockUsesXcellPur(db: MachineDb, blockId: string, sessionId: string): Promise<boolean> {
  try {
    const blk = await db.from("session_blocks").select("studio_machine_id").eq("id", blockId).eq("session_id", sessionId).limit(1);
    if (blk.error || !Array.isArray(blk.data) || blk.data.length !== 1) return false;
    const unit = (blk.data[0] as { studio_machine_id?: unknown }).studio_machine_id;
    if (typeof unit !== "string" || unit.trim() === "") return false;
    const m = await db.from("studio_machines").select("id").eq("id", unit.trim()).eq("machine_profile_id", XCELL_PUR_PROFILE_ID).limit(1);
    return !m.error && Array.isArray(m.data) && m.data.length === 1;
  } catch {
    return false;
  }
}
