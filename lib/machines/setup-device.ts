import type { MachineDb } from "./machine-queries";
import type { StudioDevice } from "./selection";
import { listStudioDevices } from "./studio-devices";
import { listUnspecifiedMachines } from "./unspecified-machine";

export async function findSetupDevice(
  db: MachineDb,
  studioId: string,
  deviceId: string | null,
): Promise<StudioDevice | undefined> {
  const inventory = await listStudioDevices(db, studioId);
  const registered = inventory.devices.find((d) => d.deviceId === deviceId);
  if (registered) return registered;

  const placeholders = await listUnspecifiedMachines(db, studioId);
  return placeholders.ok ? placeholders.value.find((d) => d.deviceId === deviceId) : undefined;
}
