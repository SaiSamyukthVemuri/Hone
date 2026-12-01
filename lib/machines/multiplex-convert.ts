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

export const MULTIPLEX_CONVERT_TITLE = "Switch this area to MultiPlex?";
export const MULTIPLEX_CONVERT_BODY =
  "MultiPlex has its own readings (EL, slow and flash thermolysis, pulse count). This area holds readings from the earlier setup, so it cannot hold both. " +
  "Switching makes a MultiPlex area with the same body areas, probe, lot, notes and observations, and removes this area's earlier readings from this visit. " +
  "Other visits are not changed. Anything you have typed here and not saved is not carried over.";
export const MULTIPLEX_CONVERT_NO_READINGS = "No readings have been entered in this area yet.";
export const MULTIPLEX_CONVERT_CONFIRM = "Switch this area to MultiPlex";
export const MULTIPLEX_CONVERT_CANCEL = "Keep this area as it is";
export const MULTIPLEX_CONVERT_PENDING = "Switching…";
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
  "The MultiPlex area was made, but the earlier area could not be removed yet. Press Switch again to finish; it will not make a second area.";
export const MULTIPLEX_CONVERT_FAILED = "Could not switch this area to MultiPlex. Nothing was changed. Try again.";
export const MULTIPLEX_CONVERT_RETIRE_REASON = "Replaced by a MultiPlex area (explicit switch from this chart).";

type LegacyBlockReadings = {
  mode?: string | null;
  apilus_modality?: string | null;
  energy_level?: number | string | null;
  machine_frequency?: string | null;
};
type LegacyEntryReadings = {
  thermolysis_intensity_percent?: number | string | null;
  thermolysis_duration_seconds?: number | string | null;
  galvanic_ma?: number | string | null;
  galvanic_duration_seconds?: number | string | null;
  units_of_lye?: number | string | null;
  pulse_count?: number | string | null;
};

const MODE_LABEL: Record<string, string> = { thermo: "Thermolysis", blend: "Blend", galvanic: "Galvanic" };

const present = (v: unknown): boolean => v !== null && v !== undefined && String(v).trim() !== "";

/** The legacy readings this area holds, as label/value rows for the read-only list. The same fields the database guard counts as a reading. */
export function legacyReadingRows(block: LegacyBlockReadings | null | undefined, entry: LegacyEntryReadings | null | undefined): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [];
  const add = (label: string, v: unknown, unit = "") => {
    if (present(v)) rows.push({ label, value: `${String(v).trim()}${unit}` });
  };
  if (present(block?.mode)) rows.push({ label: "Mode", value: MODE_LABEL[String(block?.mode)] ?? String(block?.mode) });
  add("Modality", block?.apilus_modality);
  add("Energy level", block?.energy_level);
  add("Frequency", block?.machine_frequency);
  add("Thermolysis intensity", entry?.thermolysis_intensity_percent, "%");
  add("Thermolysis duration", entry?.thermolysis_duration_seconds, " s");
  add("Galvanic current", entry?.galvanic_ma, " mA");
  add("Galvanic duration", entry?.galvanic_duration_seconds, " s");
  add("Units of lye", entry?.units_of_lye);
  if (rows.length > 0) add("Pulse count", entry?.pulse_count);
  return rows;
}

export type LegacyReadingGroup = { title: string; rows: { label: string; value: string }[] };
type LegacyPassFields = LegacyEntryReadings & { id?: string; deleted_at?: string | null; hairs_treated?: number | string | null; comments?: string | null };

/**
 * EVERY reading the switch retires, so nothing is lost without being shown: the area's own setup rows once, then one group per LIVE pass (the retire voids all of
 * them). Only the FIRST pass's hair count, note and observations are carried to the new area, so the later passes also list those.
 */
export function legacyReadingGroups(block: LegacyBlockReadings | null | undefined, entries: ReadonlyArray<LegacyPassFields> | null | undefined): LegacyReadingGroup[] {
  const live = (entries ?? []).filter((e) => !e.deleted_at);
  const groups: LegacyReadingGroup[] = [];
  const area = legacyReadingRows(block, null).filter((r) => r.label !== "Pulse count");
  if (area.length > 0) groups.push({ title: "This area", rows: area });
  live.forEach((e, i) => {
    const rows = legacyReadingRows(null, e);
    if (i > 0) {
      if (present(e.hairs_treated)) rows.push({ label: "Hairs treated", value: String(e.hairs_treated).trim() });
      if (present(e.comments)) rows.push({ label: "Notes", value: String(e.comments).trim() });
    }
    if (rows.length > 0) groups.push({ title: live.length > 1 ? `Pass ${i + 1} of ${live.length}` : "Pass", rows });
  });
  return groups;
}
/** How many passes the retire will void (each is listed above when it holds anything). */
export const legacyPassCount = (entries: ReadonlyArray<{ deleted_at?: string | null }> | null | undefined): number => (entries ?? []).filter((e) => !e.deleted_at).length;

export const MULTIPLEX_CONVERT_NEW_AREA_REMOVED =
  "The MultiPlex area made earlier for this switch was removed, so nothing was retired and this area is unchanged. Press Switch again to make a fresh MultiPlex area.";
export const MULTIPLEX_CONVERT_UNKNOWN =
  "The answer was lost, so we cannot tell whether the switch finished. Reload the chart. If a MultiPlex area is there, use Finish switching on the earlier area. If not, press Switch again.";
export const MULTIPLEX_CONVERT_CHANGED =
  "This area was changed after you pressed Switch, so that attempt cannot be repeated. Press Switch again to start a fresh switch. If a MultiPlex area from the earlier attempt is already in this visit, remove the extra one afterwards.";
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
const areaSignature = (b: PendingBlock): string => {
  const rows = b.structured_areas && b.structured_areas.length > 0 ? b.structured_areas.map((a) => `${a.area}|${a.laterality}`) : b.primary_area ? [`${b.primary_area}|${b.side ?? ""}`] : [];
  return rows.sort().join(";");
};
/**
 * A switch whose create committed but whose retire did not (the practitioner closed the tab): a LIVE legacy area (no machine identity) with a LATER live native
 * MultiPlex area carrying the same body areas, probe and lot. The create key is not readable (block_write_receipts grants nothing to any role), so this is read
 * from the visit's own areas, so a look-alike may be a genuine second area: it only ever OFFERS (with Keep both) "Finish switching this area"; it never retires anything by itself, so a look-alike cannot lose an area.
 */
export function pendingMultiplexConversions(blocks: ReadonlyArray<PendingBlock>): Map<string, string> {
  const live = blocks.filter((b) => !b.deleted_at);
  const out = new Map<string, string>();
  for (const l of live) {
    if (l.machine_profile_id !== null || l.studio_machine_id !== null) continue;
    const sig = areaSignature(l);
    if (!sig) continue;
    const twin = live.find(
      (n) => n.id !== l.id && n.machine_mode_key === "multiplex" && n.sort_order > l.sort_order && n.probe_key === l.probe_key && n.probe_lot_number === l.probe_lot_number && areaSignature(n) === sig,
    );
    if (twin) out.set(l.id, twin.id);
  }
  return out;
}
