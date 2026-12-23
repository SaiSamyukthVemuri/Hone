import type { Preselect } from "@/lib/machines/preselect";
import { isMissingCommand } from "@/lib/machines/save-attempt";
import type { StudioDevice } from "@/lib/machines/selection";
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

export function resolveStudioDefault(input: {
  creating: boolean;
  unitId: string | null;
  devices: ReadonlyArray<StudioDevice>;
  legacyOffered: boolean;
  isSelectable: (d: StudioDevice) => boolean;
  modelDefault: Preselect;
}): Preselect {
  if (!input.creating) return null;
  const unit = input.unitId ? input.devices.find((d) => d.deviceId === input.unitId) : undefined;
  if (unit && unit.retiredAt === null && unit.isUnspecified !== true && input.isSelectable(unit)) {
    // Constraint: the picker lists a registered xCell Pur as the one xCell entry while that entry is offered.
    if (input.legacyOffered && unit.profileId === XCELL_PUR_PROFILE_ID) return { kind: "legacy" };
    return { kind: "native", deviceId: unit.deviceId };
  }
  return input.modelDefault;
}

const GENERIC = "The default machine could not be saved. Nothing was changed.";

export async function setStudioDefaultUnit(
  studioId: string,
  unitId: string | null,
  rpc: Rpc,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const { data, error } = unitId
      ? await rpc("set_studio_default_machine", { p_studio: studioId, p_machine: unitId })
      : await rpc("clear_studio_default_machine", { p_studio: studioId });
    if (error) return { ok: false, error: GENERIC };
    if (data === "changed" || data === "unchanged") return { ok: true };
    if (data === "not_found") return { ok: false, error: "That machine is retired or no longer registered. Nothing was changed." };
    return { ok: false, error: GENERIC };
  } catch {
    return { ok: false, error: GENERIC };
  }
}
