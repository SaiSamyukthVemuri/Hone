import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import { isNativeMachineBlock } from "@/lib/machines/legacy-machine";
import { readingsForBlock, type MachineDb } from "@/lib/machines/machine-queries";
import { latestMachineSetup } from "@/lib/machines/recorded-summary";
import type { MachineSetupRead } from "@/lib/sessions/machine-setup-line";

export type MachineSetupBlock = {
  id: string;
  session_id: string;
  machine_profile_id?: string | null;
  machine_mode_key?: string | null;
  studio_machine_id?: string | null;
};

export async function readMachineSetups(
  blocks: readonly MachineSetupBlock[],
  connect: () => Promise<MachineDb>,
): Promise<Map<string, MachineSetupRead>> {
  const out = new Map<string, MachineSetupRead>();
  const native = [...new Map(blocks.filter((b) => isNativeMachineBlock(b)).map((b) => [b.id, b])).values()];
  if (native.length === 0) return out;
  const db = await connect();
  await Promise.all(
    native.map(async (b) => {
      const got = await readingsForBlock(db, b.id, b.session_id).catch(() => null);
      if (!got || !got.ok) {
        out.set(b.id, "unavailable");
        return;
      }
      const setup = latestMachineSetup(got.value, MACHINE_CATALOGUE);
      if (setup) out.set(b.id, setup);
    }),
  );
  return out;
}
