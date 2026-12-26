import { studioHasLegacyMachineHistory } from "@/lib/supabase/queries";
import { hasRegisteredUnit, studioHasXcell } from "./enabled-machines";
import { LEGACY_MACHINE_PROFILE_ID, legacyMachineOffer } from "./legacy-machine";
import type { MachineDb } from "./machine-queries";
import { listStudioDevices } from "./studio-devices";
import { catalogueForRuntime } from "./synthetic-profile";
import { XCELL_PUR_PROFILE_ID } from "./xcell-pur";
import { readXcellStanding } from "./xcell-standing";

// Constraint: a new area stores this machine, so it is named only when no other one can be used.
export async function readSoleMachine(db: MachineDb, studioId: string): Promise<string | null> {
  try {
    const [inventory, charted] = await Promise.all([
      listStudioDevices(db, studioId),
      studioHasLegacyMachineHistory(studioId, LEGACY_MACHINE_PROFILE_ID),
    ]);
    if (!charted || inventory.source === "unreadable") return null;
    const live = inventory.devices.filter((d) => d.retiredAt === null);
    if (live.some((d) => d.profileId !== XCELL_PUR_PROFILE_ID)) return null;
    const xcell = live.length > 0 ? "owned" : await readXcellStanding(studioId, hasRegisteredUnit(inventory.devices));
    if (studioHasXcell(xcell, inventory.devices) !== true) return null;
    return legacyMachineOffer(catalogueForRuntime())?.label ?? null;
  } catch {
    return null;
  }
}
