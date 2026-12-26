import { unstable_isUnrecognizedActionError } from "next/navigation";
import type { NativeReadings } from "@/lib/sessions/reuse-settings";
import type { ReadingsRead } from "./machine-setup-actions";

export async function lastVisitReadings(clientId: string, sessionId: string, blockIds: string[]) {
  const read: Record<string, NativeReadings[string]> = {};
  const names: Record<string, string> = {};
  const actions = await import("./machine-setup-actions").catch(() => null);
  if (!actions) return { read, names };

  function collect(blockId: string, got: ReadingsRead | undefined) {
    if (!got?.ok || !Array.isArray(got.readings) || !got.readings.every((r) => r?.blockId === blockId)) return;
    read[blockId] = { readings: got.readings, unavailable: got.readings.length === 0 };
    Object.assign(names, got.unitNames);
  }

  let i = 0;
  while (i + 1 < blockIds.length && typeof actions.readingsForBlockPairAction === "function") {
    const first = blockIds[i];
    const second = blockIds[i + 1];
    try {
      const pair = await actions.readingsForBlockPairAction({ clientId, sessionId, blockIds: [first, second] });
      if (pair) {
        collect(first, pair[first]);
        collect(second, pair[second]);
        i += 2;
        continue;
      }
    } catch (error) {
      if (unstable_isUnrecognizedActionError(error)) break;
    }
    // Constraint: A lost reply leaves the first unavailable. Reauthorize the rest one at a time.
    i++;
    break;
  }
  for (const blockId of blockIds.slice(i)) {
    collect(blockId, await actions.readingsForBlockAction({ blockId, clientId, sessionId }).catch(() => undefined));
  }
  return { read, names };
}
