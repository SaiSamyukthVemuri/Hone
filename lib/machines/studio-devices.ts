import { listStudioMachines, type MachineDb } from "./machine-queries";
import type { StudioDevice } from "./selection";

export type InventorySource =
  | "empty-for-studio"
  /** The read failed. Emptiness here means nothing about the studio. */
  | "unreadable";

export type StudioInventory = {
  devices: StudioDevice[];
  source: InventorySource | "ok";
  reason: string | null;
};

export const INVENTORY_SOURCE = {
  table: "public.studio_machines",
  columns: [
    "id",
    "studio_id",
    "machine_profile_id",
    "machine_profile_version",
    "display_name",
    "installed_options",
    "retired_at",
  ],
  note:
    "One row per physical unit, studio-scoped, owner-only write and member " +
    "read. Created by the machine-inventory migration; the number lives in " +
    "that file and in its reservation, never here.",
} as const;

export async function listStudioDevices(
  db: MachineDb,
  studioId: string,
): Promise<StudioInventory> {
  const result = await listStudioMachines(db, studioId);

  if (!result.ok) {
    return {
      devices: [],
      source: "unreadable",
      reason:
        "Your machines could not be read just now, so none can be offered. " +
        "This is not the same as having none registered - do not add a " +
        "duplicate until the list loads.",
    };
  }

  if (result.value.length === 0) {
    return {
      devices: [],
      source: "empty-for-studio",
      reason: "This studio has no machine registered yet.",
    };
  }

  return { devices: result.value, source: "ok", reason: null };
}

export function inventoryUnavailable(inv: StudioInventory): boolean {
  return inv.source === "unreadable";
}
