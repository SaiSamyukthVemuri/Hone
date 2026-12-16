import type { SupabaseClient } from "@supabase/supabase-js";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { dbErrorCode } from "@/lib/logging/error-class";

export const PROFILE_INTELLIGENCE_BLOCK_COLUMNS =
  "id, session_id, primary_area, side, block_name, mode, apilus_modality, energy_level, machine_frequency, machine_profile_id, machine_mode_key, studio_machine_id, probe_label, minutes_performed, tolerance_rating, reaction_type, caution_for_next_session, caution_note, electrolysis_entries(hairs_treated, observation_chips, deleted_at)";

export type ProfileIntelligenceBlocksRead<Row> =
  | { ok: true; rows: Row[] }
  | { ok: false; code: string | null };

export async function readProfileIntelligenceBlocks<Row>(
  supabase: SupabaseClient,
  studioId: string,
  sessionIds: readonly string[],
): Promise<ProfileIntelligenceBlocksRead<Row>> {
  if (sessionIds.length === 0) return { ok: true, rows: [] };
  let firstCode: string | null = null;
  const read = await readInChunks<Row>(sessionIds, async (chunk) => {
    const res = await supabase
      .from("session_blocks")
      .select(PROFILE_INTELLIGENCE_BLOCK_COLUMNS)
      .eq("studio_id", studioId)
      .in("session_id", chunk)
      .is("deleted_at", null);
    if (res.error && firstCode === null) firstCode = dbErrorCode(res.error);
    return { data: (res.data ?? null) as Row[] | null, error: res.error ? dbErrorCode(res.error) : null };
  });
  return read.ok ? { ok: true, rows: read.rows } : { ok: false, code: firstCode };
}
