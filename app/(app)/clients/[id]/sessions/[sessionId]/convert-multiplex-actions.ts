"use server";

// HON-8: switch a SAVED legacy treatment area to MultiPlex, by an explicit step. See lib/machines/multiplex-convert.ts for why (0310 refuses a native identity on
// an area that holds legacy readings). It uses only commands that already exist: the area create command with its identity (0301) and a retry key, then the
// area retire (0123). No new write path, no migration.
//
//   1. The OLD area is read from the database (never from the browser): its body areas, probe, lot and confirmation, response, minutes and its first entry's
//      hair count, note and chips. The legacy readings are the one thing NOT carried.
//   2. The NEW native area is created through createTreatmentAreaWithEntryAction, identity only (no readings), keyed by the old area's id. A retry of a press
//      whose answer was lost presents the same key and is answered with the area already made.
//   3. Only then is the OLD area retired. With NO photos, by the atomic 0123 area-remove (block and entries together). With photos, 0123 is NEVER used,
//      because it voids block-scoped photos: the passes are voided one by one with the existing pass-void, then the block alone is retired. Nothing
//      touches a photo, and a retry finishes whichever steps are left. (A photo's link to its area is immutable, 0093, so it stays on the retired area;
//      the visit's photos and the client's Photos page read by session and client, not by a live area, and still show it, named for that area.)
// A failure after step 2 and before step 3 finishes leaves two areas until the practitioner presses again; the press finishes the retire and makes no second
// area. A failure at step 2 leaves the old area exactly as it was.

import { createClient } from "@/lib/supabase/server";
import { resolveWritingIdentity } from "@/lib/supabase/writing-identity";
import { assertSessionForClient, SessionLineageError } from "@/lib/sessions/session-lineage";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";
import { XCELL_MULTIPLEX_MODE_KEY } from "@/lib/machines/xcell-route";
import {
  MULTIPLEX_CONVERT_FAILED,
  MULTIPLEX_CONVERT_PARTIAL,
  MULTIPLEX_CONVERT_RETIRE_REASON,
  multiplexConvertKey,
} from "@/lib/machines/multiplex-convert";
import { createTreatmentAreaWithEntryAction, removeSessionAreaAction, softDeleteSessionBlockAction } from "./block-actions";
import { deleteElectrolysisEntryAction } from "./actions";

export type ConvertToMultiplexResult =
  | { ok: true; newBlockId: string }
  | { ok: false; error: string; /** The create may have committed: press again to finish. */ partial?: boolean };

type OldBlock = {
  id: string;
  session_id: string;
  deleted_at: string | null;
  machine_profile_id: string | null;
  studio_machine_id: string | null;
  minutes_performed: number | null;
  probe_key: string | null;
  probe_lot_number: string | null;
  probe_inventory_item_id: string | null;
  probe_lot_confirmed: boolean | null;
  tolerance_rating: number | null;
  reaction_type: string | null;
  reaction_notes: string | null;
  caution_for_next_session: boolean | null;
  caution_note: string | null;
  numbing_status: string | null;
  numbing_notes: string | null;
};

export async function convertAreaToMultiplexAction(input: {
  clientId: string;
  sessionId: string;
  blockId: string;
  /** The MultiPlex route's unit (the registered xCell unit, or the placeholder), exactly as the new-area MultiPlex choice sends it. */
  multiplexDeviceId: string;
}): Promise<ConvertToMultiplexResult> {
  const who = await resolveWritingIdentity();
  if (!who.ok) return { ok: false, error: who.error };
  const { practitioner, studio } = who.value;
  if (!practitioner.active) return { ok: false, error: "Inactive practitioners cannot log sessions." };
  try {
    await assertSessionForClient(studio.id, input.clientId, input.sessionId);
  } catch (cause) {
    if (cause instanceof SessionLineageError) {
      return { ok: false, error: "This treatment could not be confirmed as this client's. Reload the chart before switching - nothing was changed." };
    }
    throw cause;
  }

  const supabase = await createClient();
  // The old area, LIVE OR RETIRED: a retry after the retire committed still finds it and answers from the key.
  const { data: oldRow, error: oldErr } = await supabase
    .from("session_blocks")
    .select(
      "id, session_id, deleted_at, machine_profile_id, studio_machine_id, minutes_performed, probe_key, probe_lot_number, probe_inventory_item_id, probe_lot_confirmed, tolerance_rating, reaction_type, reaction_notes, caution_for_next_session, caution_note, numbing_status, numbing_notes",
    )
    .eq("studio_id", studio.id)
    .eq("id", input.blockId)
    .maybeSingle();
  if (oldErr || !oldRow) return { ok: false, error: MULTIPLEX_CONVERT_FAILED };
  const old = oldRow as unknown as OldBlock;
  if (old.session_id !== input.sessionId) return { ok: false, error: MULTIPLEX_CONVERT_FAILED };
  // Only a legacy area converts. One that already has a machine identity (native MultiPlex or any registered unit) is never rewritten here.
  if (old.machine_profile_id !== null || old.studio_machine_id !== null) {
    return { ok: false, error: "This area already has a machine recorded, so it cannot be switched." };
  }
  const oldLive = old.deleted_at === null;

  let photoCount = 0;
  if (oldLive) {
    const { count, error: imgErr } = await supabase
      .from("treatment_images")
      .select("id", { count: "exact", head: true })
      .eq("studio_id", studio.id)
      .eq("session_block_id", old.id)
      .is("deleted_at", null);
    if (imgErr) return { ok: false, error: MULTIPLEX_CONVERT_FAILED };
    photoCount = count ?? 0;
  }

  const [{ data: areaRows, error: areaErr }, { data: entryRows, error: entryErr }] = await Promise.all([
    supabase.from("session_block_areas").select("area, laterality, display_order").eq("session_block_id", old.id).order("display_order", { ascending: true }),
    supabase
      .from("electrolysis_entries")
      .select("hairs_treated, comments, observation_chips")
      .eq("block_id", old.id)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(1),
  ]);
  if (areaErr || entryErr) return { ok: false, error: MULTIPLEX_CONVERT_FAILED };
  const entry = (entryRows ?? [])[0] as { hairs_treated: number | null; comments: string | null; observation_chips: string[] | null } | undefined;

  const created = await createTreatmentAreaWithEntryAction({
    clientId: input.clientId,
    sessionId: input.sessionId,
    // The native area carries no legacy mode, modality, energy or frequency: those are the readings being replaced.
    mode: null,
    apilusModality: null,
    energyLevel: null,
    machineFrequency: null,
    minutesPerformed: old.minutes_performed,
    probeOptionKey: old.probe_key,
    probeLotNumber: old.probe_lot_number,
    probeInventoryItemId: old.probe_inventory_item_id,
    probeLotConfirmed: Boolean(old.probe_lot_confirmed),
    areas: (areaRows ?? []).map((a) => ({ area: a.area as string, laterality: a.laterality as string })),
    readings: {
      hairsTreated: entry?.hairs_treated ?? null,
      comments: entry?.comments ?? null,
      observationChips: entry?.observation_chips ?? null,
    },
    toleranceRating: old.tolerance_rating,
    reactionType: old.reaction_type,
    reactionNotes: old.reaction_notes,
    cautionForNextSession: Boolean(old.caution_for_next_session),
    cautionNote: old.caution_note,
    numbingStatus: old.numbing_status,
    numbingNotes: old.numbing_notes,
    createKey: multiplexConvertKey(old.id),
    machineIdentity: { machineId: input.multiplexDeviceId, modeKey: XCELL_MULTIPLEX_MODE_KEY, profileId: XCELL_PUR_PROFILE_ID },
  });
  if (!created.ok) {
    // Nothing was retired. An UNRESOLVED answer means the create may have committed; pressing again presents the same key.
    return { ok: false, error: created.error, ...(created.unresolved ? { partial: true } : {}) };
  }
  const newBlockId = created.block.id;

  if (oldLive) {
    if (photoCount === 0) {
      const removed = await removeSessionAreaAction({
        clientId: input.clientId,
        sessionId: input.sessionId,
        blockId: old.id,
        reason: MULTIPLEX_CONVERT_RETIRE_REASON,
      });
      if (!removed.ok) return { ok: false, error: MULTIPLEX_CONVERT_PARTIAL, partial: true };
    } else {
      // PHOTOS: passes first, then the block alone. Each step is safe to repeat: a pass already voided is skipped and a retry finishes the rest.
      const { data: live, error: liveErr } = await supabase.from("electrolysis_entries").select("id").eq("block_id", old.id).is("deleted_at", null);
      if (liveErr) return { ok: false, error: MULTIPLEX_CONVERT_PARTIAL, partial: true };
      for (const e of live ?? []) {
        const form = new FormData();
        form.set("id", String(e.id));
        form.set("session_id", input.sessionId);
        form.set("client_id", input.clientId);
        form.set("reason", MULTIPLEX_CONVERT_RETIRE_REASON);
        try {
          await deleteElectrolysisEntryAction(form);
        } catch (err) {
          // Already voided (a retry, or another tab) is the state we want. Anything else stops here, before the block is touched.
          if (!(err instanceof Error && /already been removed/i.test(err.message))) return { ok: false, error: MULTIPLEX_CONVERT_PARTIAL, partial: true };
        }
      }
      const retired = await softDeleteSessionBlockAction({ clientId: input.clientId, sessionId: input.sessionId, blockId: old.id, reason: MULTIPLEX_CONVERT_RETIRE_REASON });
      if (!retired.ok) return { ok: false, error: MULTIPLEX_CONVERT_PARTIAL, partial: true };
    }
  }
  return { ok: true, newBlockId };
}

/** How many live photos are attached to this area, for the panel's line about them. Read-only. */
export async function areaPhotoCountAction(input: { clientId: string; sessionId: string; blockId: string }): Promise<{ ok: true; count: number } | { ok: false }> {
  const who = await resolveWritingIdentity();
  if (!who.ok) return { ok: false };
  const { studio } = who.value;
  try {
    await assertSessionForClient(studio.id, input.clientId, input.sessionId);
  } catch (cause) {
    if (cause instanceof SessionLineageError) return { ok: false };
    throw cause;
  }
  const supabase = await createClient();
  const { count, error } = await supabase
    .from("treatment_images")
    .select("id", { count: "exact", head: true })
    .eq("studio_id", studio.id)
    .eq("client_id", input.clientId)
    .eq("session_id", input.sessionId)
    .eq("session_block_id", input.blockId)
    .is("deleted_at", null);
  return error ? { ok: false } : { ok: true, count: count ?? 0 };
}
