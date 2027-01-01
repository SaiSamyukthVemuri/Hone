import { unstable_isUnrecognizedActionError } from "next/navigation";
import type { NativeReadings } from "@/lib/sessions/reuse-settings";
import type { ReadingsRead } from "./machine-setup-actions";

export async function lastVisitReadings(
  clientId: string,
  sessionId: string,
  blockIds: string[],
  stillNeeded: (canComplete: boolean) => boolean = () => true,
) {
  const read: Record<string, NativeReadings[string]> = {};
  const names: Record<string, string> = {};
  const actions = await import("./machine-setup-actions").catch(() => null);
  if (!actions) return { read, names };

  let usable = 0;
  function collect(blockId: string, got: ReadingsRead | undefined) {
    if (!got?.ok || !Array.isArray(got.readings) || !got.readings.every((r) => r?.blockId === blockId)) return;
    read[blockId] = { readings: got.readings, unavailable: got.readings.length === 0 };
    if (got.readings.length) usable++;
    Object.assign(names, got.unitNames);
  }

  let i = 0;
  while (i + 1 < blockIds.length && typeof actions.readingsForBlockPairAction === "function") {
    if (!stillNeeded(usable === i)) return { read, names };
    const first = blockIds[i];
    const second = blockIds[i + 1];
    try {
      const pair = await actions.readingsForBlockPairAction({ clientId, sessionId, blockIds: [first, second] });
      collect(first, pair?.[first]);
      collect(second, pair?.[second]);
      i += 2;
    } catch (error) {
      // Constraint: A refused pair is final. Only a missing action or lost reply falls back to single reads.
      if (!unstable_isUnrecognizedActionError(error)) i++;
      break;
    }
  }
  // Security: Older runtimes can read historical settings for removed blocks. Never downgrade to that reader.
  if (typeof actions.readingsForCopyBlockAction !== "function") return { read, names };
  for (; i < blockIds.length; i++) {
    if (!stillNeeded(usable === i)) break;
    const blockId = blockIds[i];
    try {
      collect(blockId, await actions.readingsForCopyBlockAction({ blockId, clientId, sessionId }));
    } catch (error) {
      if (unstable_isUnrecognizedActionError(error)) break;
    }
  }
  return { read, names };
}
