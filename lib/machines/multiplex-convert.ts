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

// The offer on a legacy area that has a MultiPlex look-alike in the same visit. It RETIRES ONLY: it never makes an area.
export const MULTIPLEX_PENDING_TITLE = "A MultiPlex area like this one is already in this visit.";
export const MULTIPLEX_PENDING_BODY =
  "If you were switching this area to MultiPlex and it was not finished, finish by removing this earlier copy. If this is a second area on purpose, keep both areas.";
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
import { areaSignature, carriedProbeKey } from "./legacy-area-shape";
/** The old area a conversion key names, or null for any other key. `mpx-convert-<old id>` or `mpx-convert-<old id>-g<N>`. */
export function convertClaimOldId(key: string): string | null {
  const m = /^mpx-convert-(.+?)(?:-g\d+)?$/.exec(key);
  return m ? m[1]!.toLowerCase() : null;
}
/** One recorded conversion: the create claim the keyed create wrote (read-only to members) maps the conversion key to the area it made. */
export type ConvertClaim = { oldId: string; newId: string };

/**
 * A switch whose create committed but whose retire did not (the practitioner closed the tab): a LIVE legacy area (no machine identity) paired with the live native
 * MultiPlex area it was converted into.
 *  - THE PAIR IS IDENTIFIED BY THE CONVERSION'S OWN RECORD. The keyed create wrote a claim (treatment_area_create_claims, readable by studio members) mapping the key
 *    `mpx-convert-<old id>[-gN]` to the area it made, so the pair never depends on the two areas still looking alike: body areas, probe and lot edited in the same
 *    Save are carried over and recovery still finds it.
 *  - FALLBACK, for a pair made before this record was read (#1926's panel, whose twin has the same body areas, probe and lot): the look-alike match as before.
 * It only ever OFFERS (with Keep both) "Finish switching this area"; it never retires anything by itself, and an unrelated look-alike with no record is only
 * offered through the fallback, so it still cannot lose an area without the practitioner's confirmation.
 */
export function pendingMultiplexConversions(blocks: ReadonlyArray<PendingBlock>, claims: ReadonlyArray<ConvertClaim> = []): Map<string, string> {
  const live = blocks.filter((b) => !b.deleted_at);
  const out = new Map<string, string>();
  for (const l of live) {
    if (l.machine_profile_id !== null || l.studio_machine_id !== null) continue;
    const claimed = claims.find((c) => c.oldId === l.id.toLowerCase());
    const byClaim = claimed ? live.find((n) => n.id === claimed.newId && n.id !== l.id && n.machine_mode_key === "multiplex" && n.sort_order > l.sort_order) : undefined;
    if (byClaim) {
      out.set(l.id, byClaim.id);
      continue;
    }
    const sig = areaSignature(l);
    if (!sig) continue;
    const twin = live.find(
      (n) => n.id !== l.id && n.machine_mode_key === "multiplex" && n.sort_order > l.sort_order && carriedProbeKey(n) === carriedProbeKey(l) && n.probe_lot_number === l.probe_lot_number && areaSignature(n) === sig,
    );
    if (twin) out.set(l.id, twin.id);
  }
  return out;
}
