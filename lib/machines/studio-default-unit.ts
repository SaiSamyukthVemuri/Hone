import type { Preselect } from "@/lib/machines/preselect";
import { isMissingCommand } from "@/lib/machines/save-attempt";
import { isRegisteredUnit, type StudioDevice } from "@/lib/machines/selection";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";

type Rpc = (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string | null; message?: string } | null }>;

export type StudioDefaultUnitRead = { kind: "ok"; unitId: string | null } | { kind: "absent" } | { kind: "failed" };

export async function readStudioDefaultUnit(studioId: string, rpc: Rpc): Promise<StudioDefaultUnitRead> {
  try {
    const { data, error } = await rpc("get_studio_default_machine");
    if (isMissingCommand(error)) return { kind: "absent" };
    if (error || !Array.isArray(data)) return { kind: "failed" };
    const mine = data.find((r) => !!r && typeof r === "object" && (r as { studio_id?: unknown }).studio_id === studioId) as
      | { studio_machine_id?: unknown }
      | undefined;
    const unitId = typeof mine?.studio_machine_id === "string" ? mine.studio_machine_id : null;
    return { kind: "ok", unitId };
  } catch {
    return { kind: "failed" };
  }
}

// Constraint: the default is a model. A stored unit only decides between several live units of that model.
export function severalOfDefaultModel(devices: ReadonlyArray<StudioDevice>, defaultModel: string | null): boolean {
  return defaultModel !== null && devices.filter((d) => d.retiredAt === null && isRegisteredUnit(d) && d.profileId === defaultModel).length > 1;
}

export function resolveStudioDefault(input: {
  creating: boolean;
  unitId: string | null;
  defaultModel: string | null;
  devices: ReadonlyArray<StudioDevice>;
  isSelectable: (d: StudioDevice) => boolean;
  legacyOffered: boolean;
  modelDefault: Preselect;
}): Preselect {
  if (!input.creating) return null;
  if (input.modelDefault !== null || input.unitId === null) return input.modelDefault;
  // Constraint: the picker hides xCell units beside the xCell choice.
  if (input.legacyOffered && input.defaultModel === XCELL_PUR_PROFILE_ID) return null;
  if (!severalOfDefaultModel(input.devices, input.defaultModel)) return null;
  const unit = input.devices.find((d) => d.deviceId === input.unitId && d.profileId === input.defaultModel && d.retiredAt === null && isRegisteredUnit(d));
  return unit && input.isSelectable(unit) ? { kind: "native", deviceId: unit.deviceId } : null;
}
