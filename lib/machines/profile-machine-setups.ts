import { thrownErrorClass, type ThrownErrorClass } from "@/lib/logging/error-class";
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

function failureClass(error: unknown): ThrownErrorClass {
  try {
    return thrownErrorClass(error);
  } catch {
    return "non_error";
  }
}

function reportReadFailure(stage: "connect" | "read", errorClass: ThrownErrorClass) {
  try {
    console.error(JSON.stringify({ event: "profile_machine_read_failed", stage, errorClass }));
  } catch {
    // Constraint: Diagnostics must not prevent the rest of the profile from loading.
  }
}

export async function readMachineSetups(
  blocks: readonly MachineSetupBlock[],
  connect: () => Promise<MachineDb>,
): Promise<Map<string, MachineSetupRead>> {
  const out = new Map<string, MachineSetupRead>();
  const native = [...new Map(blocks.filter((b) => isNativeMachineBlock(b)).map((b) => [b.id, b])).values()];
  if (native.length === 0) return out;
  let db: MachineDb;
  try {
    db = await connect();
  } catch (error) {
    reportReadFailure("connect", failureClass(error));
    for (const b of native) out.set(b.id, "unavailable");
    return out;
  }
  let reported = false;
  await Promise.all(
    native.map(async (b) => {
      const got = await readingsForBlock(db, b.id, b.session_id).catch((error: unknown) => {
        if (!reported) {
          reported = true;
          reportReadFailure("read", failureClass(error));
        }
        return null;
      });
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
