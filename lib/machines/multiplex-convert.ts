export const MULTIPLEX_CONVERT_KEY_PREFIX = "mpx-convert-";

export function multiplexConvertKey(oldBlockId: string, generation = 0): string {
  return generation > 0 ? `${MULTIPLEX_CONVERT_KEY_PREFIX}${oldBlockId}-g${generation}` : `${MULTIPLEX_CONVERT_KEY_PREFIX}${oldBlockId}`;
}

export const MULTIPLEX_INPLACE_SUMMARY_TITLE = "Saving switches this area to MultiPlex";
export const MULTIPLEX_INPLACE_SUMMARY_BODY =
  "Until you save, nothing changes: you can switch back and your entries are kept. On Save, this area's body areas, probe, lot and the notes and observations shown here move to a MultiPlex area, and the earlier readings stay in this visit's history with the earlier area. Photos stay attached to the earlier area and remain in this visit's photos. Other visits are not changed.";
export const MULTIPLEX_CONVERT_NO_READINGS = "No readings have been entered in this area yet.";
export const MULTIPLEX_CONVERT_PHOTOS_CHECKING = "Checking for photos on this area…";
export const MULTIPLEX_CONVERT_PHOTOS_UNKNOWN = "Any photos on this area are not removed or changed.";
export function multiplexConvertPhotosLine(count: number): string | null {
  if (count < 0) return MULTIPLEX_CONVERT_PHOTOS_UNKNOWN;
  if (count === 0) return null;
  const n = count === 1 ? "1 photo is" : `${count} photos are`;
  const them = count === 1 ? "It is" : "They are";
  const stay = count === 1 ? "It stays" : "They stay";
  const itWill = count === 1 ? "it will not" : "they will not";
  return `${n} attached to this area. ${them} not removed or changed. ${stay} in this visit's photos, still named for this area, and ${itWill} appear inside the new MultiPlex area.`;
}
export const MULTIPLEX_CONVERT_PARTIAL =
  "The MultiPlex area was made, but the earlier area could not be removed yet. Press Save again to finish; it will not make a second area.";
export const MULTIPLEX_CONVERT_FAILED = "Could not switch this area to MultiPlex. Nothing was changed. Try again.";
export const MULTIPLEX_CONVERT_RETIRE_REASON = "Replaced by a MultiPlex area (explicit switch from this chart).";

export { legacyReadingRows, legacyReadingGroups, legacyPassCount, legacyCarriedRows, finishCarriedSplit, normalizeLegacyArea, LEGACY_KEPT_TITLE, MULTIPLEX_CARRIED_TITLE, MULTIPLEX_HISTORY_TITLE } from "./legacy-area-shape";
export type { LegacyReadingGroup } from "./legacy-area-shape";

export const MULTIPLEX_CONVERT_NEW_AREA_REMOVED =
  "The MultiPlex area made earlier for this switch was removed, so nothing was retired and this area is unchanged. Press Save again to make a fresh MultiPlex area.";
export const MULTIPLEX_CONVERT_UNKNOWN =
  "The answer was lost, so we cannot tell whether the switch finished. Reload the chart. If a MultiPlex area is there, use Finish switching on the earlier area. If not, press Save again.";
export const MULTIPLEX_CONVERT_CHANGED =
  "This area was changed after you pressed Save, so that attempt cannot be repeated. Press Save again to start a fresh switch. If a MultiPlex area from the earlier attempt is already in this visit, remove the extra one afterwards.";
export const MULTIPLEX_CONVERT_LATE_PASS = "A pass added while switching was set aside with the earlier area; re-enter it in the MultiPlex area if you need it.";

export const MULTIPLEX_PENDING_TITLE = "A MultiPlex area was made from this one in this visit.";
export const MULTIPLEX_PENDING_BODY =
  "This area was being switched to MultiPlex and the switch was not finished. Finish by removing this earlier copy, or keep both areas.";
export const MULTIPLEX_PENDING_ACTION = "Finish switching this area";
export const MULTIPLEX_PENDING_KEEP = "Keep both areas";
export const MULTIPLEX_FINISH_TITLE = "Remove this earlier area?";
export const MULTIPLEX_FINISH_BODY =
  "The MultiPlex area stays. This earlier area, and the readings listed here, are removed from this visit's chart. Nothing new is made. Other visits are not changed.";
export const MULTIPLEX_FINISH_CONFIRM = "Remove this earlier area";
export const MULTIPLEX_FINISH_BACK = "Back";
export const MULTIPLEX_FINISH_REFUSED = "This earlier area can no longer be removed this way. Reload the chart. Nothing was changed.";

type PendingBlock = {
  id: string;
  sort_order: number;
  deleted_at?: string | null;
  machine_profile_id: string | null;
  studio_machine_id: string | null;
  machine_mode_key: string | null;
  probe_key: string | null;
  probe_lot_number: string | null;
  primary_area: string | null;
  side: string | null;
  structured_areas?: ReadonlyArray<{ area: string; laterality: string }> | null;
};
import { XCELL_PUR_PROFILE_ID } from "./xcell-pur";
import { XCELL_MULTIPLEX_MODE_KEY } from "./xcell-route";
export function convertClaimOldId(key: string): string | null {
  const m = /^mpx-convert-(.+?)(?:-g\d+)?$/.exec(key);
  return m ? m[1]!.toLowerCase() : null;
}
export type ConvertClaim = { oldId: string; newId: string; generation?: number };
export function convertClaimGeneration(key: string): number {
  const m = /-g(\d+)$/.exec(key);
  return m ? Number(m[1]) : 0;
}

export function pairsWith(legacy: PendingBlock, twin: PendingBlock, claims: ReadonlyArray<ConvertClaim>, claimsOk: boolean): boolean {
  if (!claimsOk || twin.id === legacy.id || twin.machine_profile_id !== XCELL_PUR_PROFILE_ID || twin.machine_mode_key !== XCELL_MULTIPLEX_MODE_KEY || !(Number(twin.sort_order) > Number(legacy.sort_order))) return false;
  return claims.some((c) => c.oldId === legacy.id.toLowerCase() && c.newId === twin.id);
}

export function resolveConversionPair(legacy: PendingBlock, blocks: ReadonlyArray<PendingBlock>, claims: ReadonlyArray<ConvertClaim>, claimsOk = true): string | null {
  if (legacy.deleted_at || legacy.machine_profile_id !== null || legacy.studio_machine_id !== null) return null;
  const mine = claims.filter((c) => c.oldId === legacy.id.toLowerCase());
  const gen = (id: string) => Math.max(...mine.filter((c) => c.newId === id).map((c) => c.generation ?? 0));
  const live = blocks.filter((n) => !n.deleted_at && pairsWith(legacy, n, claims, claimsOk)).sort((a, b) => gen(b.id) - gen(a.id));
  return live[0]?.id ?? null;
}

export function pendingMultiplexConversions(blocks: ReadonlyArray<PendingBlock>, claims: ReadonlyArray<ConvertClaim> = [], claimsOk = true): Map<string, string> {
  const out = new Map<string, string>();
  for (const l of blocks) {
    const twin = resolveConversionPair(l, blocks, claims, claimsOk);
    if (twin) out.set(l.id, twin);
  }
  return out;
}
