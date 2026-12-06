// HON-8 (Sam, 6 Dec, option A): READ-ONLY read of what a switched-from area recorded, keyed by the MultiPlex area that replaced it. Nothing here writes.
//
// THE LINK is the conversion's own record: the keyed create's claim maps `mpx-convert-<old id>[-gN]` to the area it made (readConvertClaims). Only an earlier area the
// SWITCH retired counts (delete_reason is the switch's own), and only the passes the switch voided with that same reason: a pass the practitioner removed before the
// switch stays removed. An earlier area that is still live is the interrupted-switch case, which the pending banner handles instead.
//
// READABILITY (no SQL needed): session_blocks, session_block_areas and treatment_area_create_claims are readable by every active studio member (is_studio_member, 0087 /
// 0159 / 0223), and electrolysis_entries by every member of the visit's studio (session_is_visible, 0087). None of those policies filters soft-deleted rows, so an owner
// and a practitioner read the same thing. A FAILED read says so (`ok: false`): the card then shows that the readings could not be loaded, never an empty history.
import { MULTIPLEX_CONVERT_RETIRE_REASON, type ConvertClaim } from "./multiplex-convert";
import type { EarlierReadings } from "./multiplex-earlier-readings";

export const EARLIER_BLOCK_COLUMNS =
  "id, session_id, deleted_at, delete_reason, mode, apilus_modality, energy_level, machine_frequency, minutes_performed, probe_label, probe_type, probe_size, primary_area, side, custom_area_detail";
export const EARLIER_PASS_COLUMNS =
  "id, block_id, created_at, deleted_at, delete_reason, hairs_treated, comments, observation_chips, thermolysis_intensity_percent, thermolysis_duration_seconds, galvanic_ma, galvanic_duration_seconds, galvanic_intensity_percent, units_of_lye, pulse_count, pulse_delay_seconds, intensity, duration_seconds, area, areas, mode, apilus_modality, energy_level, machine_frequency, minutes_performed, probe_type, probe_size";

type Res = PromiseLike<{ data: unknown; error: unknown }>;
type Q = { eq(c: string, v: unknown): Q; in(c: string, v: string[]): Q; not(c: string, op: string, v: unknown): Q; order(c: string, o: { ascending: boolean }): Q } & Res;
type EarlierDb = { from(table: string): { select(cols: string): Q } };

export type EarlierReadingsRead = { ok: boolean; byNewId: Record<string, EarlierReadings> };

export async function readEarlierReadings(db: unknown, studioId: string, sessionId: string, claims: ReadonlyArray<ConvertClaim>): Promise<EarlierReadingsRead> {
  const oldIds = [...new Set(claims.map((c) => c.oldId))];
  if (oldIds.length === 0) return { ok: true, byNewId: {} };
  const d = db as EarlierDb;
  try {
    const { data: blocks, error: blockErr } = await d
      .from("session_blocks")
      .select(EARLIER_BLOCK_COLUMNS)
      .eq("studio_id", studioId)
      .eq("session_id", sessionId)
      .in("id", oldIds)
      .not("deleted_at", "is", null)
      .eq("delete_reason", MULTIPLEX_CONVERT_RETIRE_REASON);
    if (blockErr || !Array.isArray(blocks)) return { ok: false, byNewId: {} };
    const retired = (blocks as Array<Record<string, unknown> & { id: string }>).filter((b) => b.deleted_at != null && b.delete_reason === MULTIPLEX_CONVERT_RETIRE_REASON);
    if (retired.length === 0) return { ok: true, byNewId: {} };
    const ids = retired.map((b) => b.id);
    const [{ data: areas, error: areaErr }, { data: passes, error: passErr }] = await Promise.all([
      d.from("session_block_areas").select("session_block_id, area, laterality, display_order").eq("studio_id", studioId).in("session_block_id", ids).order("display_order", { ascending: true }),
      d
        .from("electrolysis_entries")
        .select(EARLIER_PASS_COLUMNS)
        .eq("session_id", sessionId)
        .in("block_id", ids)
        .eq("delete_reason", MULTIPLEX_CONVERT_RETIRE_REASON)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true }),
    ]);
    if (areaErr || passErr || !Array.isArray(areas) || !Array.isArray(passes)) return { ok: false, byNewId: {} };
    const byNewId: Record<string, EarlierReadings> = {};
    for (const b of retired) {
      const own = (passes as Array<Record<string, unknown>>).filter((p) => p.block_id === b.id && p.delete_reason === MULTIPLEX_CONVERT_RETIRE_REASON);
      const structured = (areas as Array<{ session_block_id: string; area: string; laterality: string }>).filter((a) => a.session_block_id === b.id).map((a) => ({ area: a.area, laterality: a.laterality }));
      const entry: EarlierReadings = { block: { ...(b as Record<string, unknown>), structured_areas: structured } as EarlierReadings["block"], passes: own as EarlierReadings["passes"] };
      for (const c of claims) if (c.oldId === String(b.id).toLowerCase()) byNewId[c.newId] = entry;
    }
    return { ok: true, byNewId };
  } catch {
    return { ok: false, byNewId: {} };
  }
}
