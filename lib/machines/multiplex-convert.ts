// HON-8: an area saved WITHOUT a machine identity (a legacy area: the whole-session copy writes one, and so did every area charted before MultiPlex was native)
// holds the older machine's readings, and the database refuses to give such an area a native identity (0310: "This area already holds xCell Pur readings").
// So MultiPlex is chosen in a saved legacy area by an EXPLICIT conversion: a new native area is created from what the practitioner entered, and the old
// area is retired, this visit only. These are the pure pieces of it: the retry key, the words, the list of readings that will be replaced, and the input the
// existing create command receives. Nothing here talks to the database.

export const MULTIPLEX_CONVERT_KEY_PREFIX = "mpx-convert-";

/**
 * THE RETRY KEY IS THE OLD AREA'S ID, so it is stable for exactly one conversion. A retry of a press whose answer was lost presents the same key and the create
 * command answers it with the area it already made (no second new area). Another conversion needs another old area, which has another id and so another key.
 * A canonical retry key: letters, digits and `-`, 8 to 128 characters (lib/machines/retry-key.ts).
 */
export function multiplexConvertKey(oldBlockId: string, generation = 0): string {
  return generation > 0 ? `${MULTIPLEX_CONVERT_KEY_PREFIX}${oldBlockId}-g${generation}` : `${MULTIPLEX_CONVERT_KEY_PREFIX}${oldBlockId}`;
}

/** The quiet line shown in the form (no gate) while MultiPlex is chosen on a saved area: what Save will do. Nothing is written until Save. */
export const MULTIPLEX_INPLACE_SUMMARY_TITLE = "Saving switches this area to MultiPlex";
export const MULTIPLEX_INPLACE_SUMMARY_BODY =
  "Until you save, nothing changes: you can switch back and your entries are kept. On Save, this area's body areas, probe, lot and the notes and observations shown here move to a MultiPlex area, and the earlier readings stay in this visit's history with the earlier area. Photos stay attached to the earlier area and remain in this visit's photos. Other visits are not changed.";
export const MULTIPLEX_CONVERT_NO_READINGS = "No readings have been entered in this area yet.";
export const MULTIPLEX_CONVERT_PHOTOS_CHECKING = "Checking for photos on this area…";
export const MULTIPLEX_CONVERT_PHOTOS_UNKNOWN = "Any photos on this area are not removed or changed.";
/** The panel's line about photos. A photo is never removed: it stays in this visit's photos, named for this area (its link stays on the retired area). */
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

// The reader of a legacy area (preview and carry-forward) lives in legacy-area-shape.ts so both come from ONE function.
export { legacyReadingRows, legacyReadingGroups, legacyPassCount, legacyCarriedRows, finishCarriedSplit, normalizeLegacyArea, LEGACY_KEPT_TITLE, MULTIPLEX_CARRIED_TITLE, MULTIPLEX_HISTORY_TITLE } from "./legacy-area-shape";
export type { LegacyReadingGroup } from "./legacy-area-shape";

export const MULTIPLEX_CONVERT_NEW_AREA_REMOVED =
  "The MultiPlex area made earlier for this switch was removed, so nothing was retired and this area is unchanged. Press Save again to make a fresh MultiPlex area.";
export const MULTIPLEX_CONVERT_UNKNOWN =
  "The answer was lost, so we cannot tell whether the switch finished. Reload the chart. If a MultiPlex area is there, use Finish switching on the earlier area. If not, press Save again.";
export const MULTIPLEX_CONVERT_CHANGED =
  "This area was changed after you pressed Save, so that attempt cannot be repeated. Press Save again to start a fresh switch. If a MultiPlex area from the earlier attempt is already in this visit, remove the extra one afterwards.";
export const MULTIPLEX_CONVERT_LATE_PASS = "A pass added while switching was set aside with the earlier area; re-enter it in the MultiPlex area if you need it.";

// The offer on a legacy area whose switch to a MultiPlex area was recorded but not finished. It RETIRES ONLY: it never makes an area.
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
/** The old area a conversion key names, or null for any other key. `mpx-convert-<old id>` or `mpx-convert-<old id>-g<N>`. */
export function convertClaimOldId(key: string): string | null {
  const m = /^mpx-convert-(.+?)(?:-g\d+)?$/.exec(key);
  return m ? m[1]!.toLowerCase() : null;
}
/** One recorded conversion: the create claim the keyed create wrote (read-only to members) maps the conversion key to the area it made. */
export type ConvertClaim = { oldId: string; newId: string; /** The key's generation (0 for the first attempt). Absent reads as 0. */ generation?: number };
/** The generation a conversion key carries: 0 for `mpx-convert-<id>`, N for `mpx-convert-<id>-gN`. */
export function convertClaimGeneration(key: string): number {
  const m = /-g(\d+)$/.exec(key);
  return m ? Number(m[1]) : 0;
}

/**
 * A switch whose create committed but whose retire did not (the practitioner closed the tab): a LIVE legacy area (no machine identity) paired with the live native
 * MultiPlex area it was converted into. THE PAIR IS IDENTIFIED BY THE CONVERSION'S OWN RECORD ONLY: the keyed create wrote a claim (treatment_area_create_claims, readable by
 * studio members) mapping `mpx-convert-<old id>[-gN]` to the area it made. There is no look-alike fallback: a second area added on purpose is never offered for removal of its
 * lookalike, and two identical copies with one switched pair only the switched one. It only ever OFFERS (with Keep both); it never retires anything by itself.
 */
/**
 * THE ONE PAIR PREDICATE, used by the banner (via `resolveConversionPair`), by Finish and by the retry. `twin` is a replacement of `legacy` when a claim of `legacy` (any generation)
 * names it and it is a native xCell Pur MultiPlex area later in the sort order. A claim read that failed pairs nothing. Liveness of the two areas is the caller's.
 */
export function pairsWith(legacy: PendingBlock, twin: PendingBlock, claims: ReadonlyArray<ConvertClaim>, claimsOk: boolean): boolean {
  if (!claimsOk || twin.id === legacy.id || twin.machine_profile_id !== XCELL_PUR_PROFILE_ID || twin.machine_mode_key !== XCELL_MULTIPLEX_MODE_KEY || !(Number(twin.sort_order) > Number(legacy.sort_order))) return false;
  return claims.some((c) => c.oldId === legacy.id.toLowerCase() && c.newId === twin.id);
}

/** The live replacement of ONE legacy area, or null. Two live recorded replacements: the highest generation. (Finish accepts any recorded one through `pairsWith`.) */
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
