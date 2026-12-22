import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import { isNativeMachineBlock } from "@/lib/machines/legacy-machine";
import { readingsForBlock, unspecifiedMachineIds, type MachineDb } from "@/lib/machines/machine-queries";
import { latestMachineSetup } from "@/lib/machines/recorded-summary";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";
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
  const reads = await Promise.all(
    native.map(async (b) => ({ id: b.id, got: await readingsForBlock(db, b.id, b.session_id).catch(() => null) })),
  );
  const purRead = reads.some(({ got }) => got?.ok && got.value.some((r) => r.profileId === XCELL_PUR_PROFILE_ID));
  const placeholders = purRead ? await unspecifiedMachineIds(db) : null;
  const isUnspecified = (r: { deviceId: string; profileId: string }) =>
    r.profileId === XCELL_PUR_PROFILE_ID && (placeholders === null || placeholders.has(r.deviceId));
  for (const { id, got } of reads) {
    if (!got || !got.ok) {
      out.set(id, "unavailable");
      continue;
    }
    const setup = latestMachineSetup(got.value, MACHINE_CATALOGUE, isUnspecified);
    if (setup) out.set(id, setup);
  }
  return out;
}
