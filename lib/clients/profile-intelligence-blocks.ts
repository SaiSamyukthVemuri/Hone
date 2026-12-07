import type { SupabaseClient } from "@supabase/supabase-js";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { dbErrorCode } from "@/lib/logging/error-class";

// The client profile's Treatment Intelligence block read.
//
// It used to put every session id of the window (up to 200) into ONE
// `.in("session_id", ids)`. PostgREST carries that filter in the URL and the
// gateway refuses a request line over ~8 KiB (about 205 uuids), and the read had
// no row-cap check, so a long history could fail outright or come back cut at
// `max_rows` with no error. It now goes through `readInChunks`: one request per
// chunk of session ids, every chunk carrying the studio filter, and ANY failed
// or row-capped chunk fails the whole read. The caller turns that into
// `intelligenceUnavailable`, never a partial history shown as complete.
//
// No ordering: buildTreatmentIntelligence groups by session and does not depend
// on the order the rows arrive in, as before.

export const PROFILE_INTELLIGENCE_BLOCK_COLUMNS =
  "id, session_id, primary_area, side, block_name, mode, apilus_modality, energy_level, machine_frequency, probe_label, minutes_performed, tolerance_rating, reaction_type, caution_for_next_session, caution_note, electrolysis_entries(hairs_treated, observation_chips, deleted_at)";

export type ProfileIntelligenceBlocksRead<Row> =
  | { ok: true; rows: Row[] }
  // `code` is the first chunk error's classified code, or null when no chunk
  // errored (a chunk reached the row cap).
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
    // Only the classified code leaves the callback, never the error object.
    return { data: (res.data ?? null) as Row[] | null, error: res.error ? dbErrorCode(res.error) : null };
  });
  return read.ok ? { ok: true, rows: read.rows } : { ok: false, code: firstCode };
}
