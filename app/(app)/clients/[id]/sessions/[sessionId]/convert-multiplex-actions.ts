"use server";

// HON-8: switch a SAVED legacy treatment area to MultiPlex IN PLACE: the form swaps to the MultiPlex fields client-side (nothing is written on selection) and the normal Save calls this action. See lib/machines/multiplex-convert.ts for why (0310 refuses a native identity on
// an area that holds legacy readings). It uses only commands that already exist: the area create command with its identity (0301) and a retry key, then the
// photo-safe retire (the existing pass-void and the block-only soft-delete; never the 0123 area-remove, which voids photos). No new write path, no migration.
//
//   1. The OLD area is read from the database: its body areas, probe, lot and confirmation, response, minutes and its first entry's hair count, note and chips are
//      the BASE of what is carried. The form's current shared fields (`shared`, the practitioner's unsaved edits to areas, probe, lot, minutes, notes, observations
//      and response) are laid over it, and the lot/inventory-link guard below runs on the RESULT. The legacy readings are the one thing NOT carried.
//   2. The NEW native area is created through createTreatmentAreaWithEntryAction with its MultiPlex readings (`initialSetup`, from the form), keyed by the old area's id. A retry of a press
//      whose answer was lost presents the same key and is answered with the area already made.
//   3. Only then is the OLD area retired, ALWAYS by the photo-safe route (never the 0123 area-remove, which voids block-scoped photos, and a photo added in another
//      tab after a count of 0 would be lost): its passes are voided one by one with the existing pass-void, then the block alone is retired, then the area
//      is re-checked for a pass added in between. Nothing touches a photo; a retry finishes whichever steps are left. (A photo's link to its area is immutable,
//      0093, so it stays on the retired area; the visit's photos and the client's Photos page read by session and client, not by a live area.)
//   The keyed create can replay an area that has since been DELETED: then nothing is retired and a fresh attempt (a new key generation) is offered.
//   A separate FINISH action is retire-only for an interrupted switch: it never creates.
// A failure after step 2 and before step 3 finishes leaves two areas until the practitioner presses again; the press finishes the retire and makes no second
// area. A failure at step 2 leaves the old area exactly as it was.

import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { assertSessionForClient, SessionLineageError } from "@/lib/sessions/session-lineage";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";
import { XCELL_MULTIPLEX_MODE_KEY } from "@/lib/machines/xcell-route";
import {
  MULTIPLEX_CONVERT_CHANGED,
  MULTIPLEX_CONVERT_FAILED,
  MULTIPLEX_CONVERT_LATE_PASS,
  MULTIPLEX_CONVERT_UNKNOWN,
  MULTIPLEX_CONVERT_NEW_AREA_REMOVED,
  MULTIPLEX_FINISH_REFUSED,
  MULTIPLEX_CONVERT_PARTIAL,
  MULTIPLEX_CONVERT_RETIRE_REASON,
  MULTIPLEX_CONVERT_SHAPE_EDITED,
  multiplexConvertKey,
} from "@/lib/machines/multiplex-convert";
import { areaSignature, buildLegacyCarry, carriedProbeKey } from "@/lib/machines/legacy-area-shape";
import { createTreatmentAreaWithEntryAction, softDeleteSessionBlockAction } from "./block-actions";
import type { InitialSetupInput } from "./block-actions";
import { deleteElectrolysisEntryAction } from "./actions";

export type ConvertSharedFields = Partial<Pick<Parameters<typeof createTreatmentAreaWithEntryAction>[0],
  "minutesPerformed" | "probeOptionKey" | "probeLotNumber" | "probeLotConfirmed" | "probeInventoryItemId" | "areas" | "readings" |
  "toleranceRating" | "reactionType" | "reactionNotes" | "cautionForNextSession" | "cautionNote" | "numbingStatus" | "numbingNotes">>;

export type ConvertToMultiplexResult =
  | { ok: true; newBlockId: string; /** A line the practitioner must read before moving on (a pass added while switching was set aside). */ notice?: string }
  | { ok: false; error: string; /** The create may have committed: press again to finish. */ partial?: boolean; /** Press Switch again with this key generation: a fresh attempt. */ nextGeneration?: number };

type OldBlock = {
  updated_at: string | null;
  id: string;
  session_id: string;
  deleted_at: string | null;
  machine_profile_id: string | null;
  studio_machine_id: string | null;
  minutes_performed: number | null;
  delete_reason: string | null;
  probe_key: string | null;
  probe_label: string | null;
  probe_type: string | null;
  probe_size: string | null;
  primary_area: string | null;
  side: string | null;
  custom_area_detail: string | null;
  block_name: string | null;
  block_notes: string | null;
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
  /** 0 for the first attempt; a fresh attempt after the area it made was deleted uses the generation the answer named. */
  generation?: number;
  /** The form's CURRENT shared fields, laid over what the old area holds. Every field is optional; each is validated by the create command like any create. */
  shared?: ConvertSharedFields;
  /** The block version the form loaded. A switch of an area that was saved again since is refused like any stale edit (it would overwrite the newer values with this form's copy). */
  expectedUpdatedAt?: string | null;
  /** The MultiPlex readings the practitioner entered in the form (null/absent: identity only). Its retry key is REPLACED here by the conversion key. */
  initialSetup?: InitialSetupInput | null;
}): Promise<ConvertToMultiplexResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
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
      "id, session_id, updated_at, deleted_at, delete_reason, machine_profile_id, studio_machine_id, minutes_performed, probe_key, probe_label, probe_type, probe_size, primary_area, side, custom_area_detail, block_name, block_notes, probe_lot_number, probe_inventory_item_id, probe_lot_confirmed, tolerance_rating, reaction_type, reaction_notes, caution_for_next_session, caution_note, numbing_status, numbing_notes",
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

  const [{ data: areaRows, error: areaErr }, { data: entryRows, error: entryErr }] = await Promise.all([
    supabase.from("session_block_areas").select("area, laterality, display_order").eq("session_block_id", old.id).order("display_order", { ascending: true }),
    supabase
      .from("electrolysis_entries")
      .select("id, deleted_at, hairs_treated, comments, observation_chips")
      .eq("block_id", old.id)
      // (The reason is QUOTED: it holds parentheses, which an unquoted filter value would misread.)
      // The area's LIVE passes, plus the passes THIS switch already voided (so a retry reads what the first press read). A pass the practitioner voided is never carried over.
      .or(`deleted_at.is.null,delete_reason.eq."${MULTIPLEX_CONVERT_RETIRE_REASON}"`)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(1),
  ]);
  if (areaErr || entryErr) return { ok: false, error: MULTIPLEX_CONVERT_FAILED };
  // A STALE FORM (another tab saved this area since it opened) is refused like a stale edit. Only while the area is still LIVE: a retry after this switch retired it has
  // a newer version by construction and must still finish.
  if (old.deleted_at === null && input.expectedUpdatedAt && old.updated_at !== input.expectedUpdatedAt) {
    return { ok: false, error: "This settings block was changed elsewhere. Reload the session and re-apply your edit." };
  }
  // ONE reader of the legacy area, shared with the preview: body areas (rows, else primary_area + side), the probe, and the first pass's carried content.
  const { payload: base } = buildLegacyCarry(
    { ...old, structured_areas: (areaRows ?? []).map((a) => ({ area: a.area as string, laterality: a.laterality as never })) },
    (entryRows ?? []) as never,
  );
  // THE FORM'S CURRENT SHARED FIELDS WIN over what was last saved (the practitioner's unsaved edits, notes included). Only keys the form sent are laid over; a key the
  // form left out keeps the saved value. `readings` merges field by field so the first pass's hair count, note and observations each stay independent.
  const sharedIn = input.shared ?? {};
  // BODY AREAS, PROBE AND LOT ARE WHAT RECOVERY MATCHES ON. An interrupted switch is offered "Finish switching" only when the MultiPlex area carries the same areas, probe
  // and lot as the earlier one (the create key cannot be read back), so an edit of those three in the same Save would strand it. They are refused here, before anything is
  // made: save that edit first, then switch. Everything else (minutes, notes, observations, response, the lot's confirmation) is laid over as before.
  const sameAreas = !sharedIn.areas || sharedIn.areas.length === 0 || areaSignature({ structured_areas: sharedIn.areas as never }) === areaSignature({ structured_areas: base.areas as never });
  const sameProbe = sharedIn.probeOptionKey === undefined || (sharedIn.probeOptionKey || null) === (base.probeOptionKey || null);
  const sameLot = sharedIn.probeLotNumber === undefined || (sharedIn.probeLotNumber?.trim() || null) === (base.probeLotNumber?.trim() || null);
  if (!(sameAreas && sameProbe && sameLot)) return { ok: false, error: MULTIPLEX_CONVERT_SHAPE_EDITED };
  const payload = {
    ...base,
    ...Object.fromEntries(Object.entries(sharedIn).filter(([k, v]) => v !== undefined && k !== "readings" && !(k === "areas" && Array.isArray(v) && v.length === 0))),
    readings: { ...base.readings, ...(sharedIn.readings ?? {}) },
  } as typeof base;
  // THE RECORDED LOT IS WHAT IS STORED. A linked create re-derives the lot from the inventory item's CURRENT row, which differs when the lot was edited in Records after
  // charting. So the link rides along only while the item's lot still equals the recorded one; otherwise the recorded lot is carried as the typed snapshot (no link).
  if (payload.probeInventoryItemId) {
    const { data: item, error: itemErr } = await supabase
      .from("record_keeping_sterile_items")
      .select("lot_number, probe_key, expiry_date, date_discarded")
      .eq("studio_id", studio.id)
      .eq("id", payload.probeInventoryItemId)
      .maybeSingle();
    // The link survives only where the create's own current validation would ACCEPT it and store the recorded lot: the same lot, the same probe, and (an item that is
    // discarded or expired is linkable only on an explicit package confirmation) a confirmed block. Anything else carries the typed lot and no link.
    const todayIso = new Date().toISOString().slice(0, 10);
    const lotSame = !itemErr && !!item && String(item.lot_number ?? "").trim() === String(payload.probeLotNumber ?? "").trim() && String(item.lot_number ?? "").trim() !== "";
    const probeSame = !!item && String(item.probe_key ?? "").trim() === String(payload.probeOptionKey ?? "").trim() && String(payload.probeOptionKey ?? "").trim() !== "";
    const notCurrent = !!item && (item.date_discarded != null || (item.expiry_date != null && String(item.expiry_date) < todayIso));
    if (!(lotSame && probeSame && (!notCurrent || payload.probeLotConfirmed))) payload.probeInventoryItemId = null;
  }
  // A stale panel: the area was retired elsewhere by something other than this switch. Refuse BEFORE any create (it would make a MultiPlex area and retire nothing).
  if (old.deleted_at !== null && old.delete_reason !== MULTIPLEX_CONVERT_RETIRE_REASON) {
    return { ok: false, error: MULTIPLEX_CONVERT_FAILED };
  }

  const generation = Math.max(0, Math.trunc(input.generation ?? 0));
  const key = multiplexConvertKey(old.id, generation);
  const withSetup = input.initialSetup != null && input.initialSetup.groups.length > 0;
  const created = await createTreatmentAreaWithEntryAction({
    clientId: input.clientId,
    sessionId: input.sessionId,
    // The native area carries no legacy mode, modality, energy or frequency: those are the readings being replaced.
    mode: null,
    apilusModality: null,
    energyLevel: null,
    machineFrequency: null,
    ...payload,
    createKey: key,
    // With readings, the create's own retry key is the one the SETUP carries: the conversion key (and the MultiPlex unit and mode) replace whatever the browser sent, so a double or retried Save
    // presents the same key every time and is answered with the area already made (never a second one).
    ...(withSetup ? { initialSetup: { ...input.initialSetup!, machineId: input.multiplexDeviceId, modeKey: XCELL_MULTIPLEX_MODE_KEY, idempotencyKey: key } } : {}),
    machineIdentity: { machineId: input.multiplexDeviceId, modeKey: XCELL_MULTIPLEX_MODE_KEY, profileId: XCELL_PUR_PROFILE_ID },
  });
  if (!created.ok) {
    // Nothing was retired. An UNRESOLVED answer means the create may have committed; pressing again presents the same key.
    if (/already used|save key|retry key/i.test(created.error)) return { ok: false, error: MULTIPLEX_CONVERT_CHANGED, nextGeneration: Math.max(0, Math.trunc(input.generation ?? 0)) + 1 };
    return { ok: false, error: created.error, ...(created.unresolved ? { partial: true } : {}) };
  }
  const newBlockId = created.block.id;

  // FAIL CLOSED: a replayed key can answer with an area that was deleted since. Retiring this area then would leave the visit with none.
  // A read that FAILS (or finds no row) is not "deleted": it says nothing about the area, so it must not hand out a fresh key (that would make a second MultiPlex
  // area and leave this one unretired). Only a row that is read and carries deleted_at offers a fresh attempt.
  const { data: made, error: madeErr } = await supabase.from("session_blocks").select("id, deleted_at").eq("studio_id", studio.id).eq("id", newBlockId).maybeSingle();
  if (madeErr || !made) return { ok: false, error: MULTIPLEX_CONVERT_UNKNOWN, partial: true };
  if (made.deleted_at !== null) {
    return { ok: false, error: MULTIPLEX_CONVERT_NEW_AREA_REMOVED, nextGeneration: Math.max(0, Math.trunc(input.generation ?? 0)) + 1 };
  }

  {
    // EVERY press runs the idempotent retire, even when the block is already retired: a pass added late whose cleanup failed after the block was retired is finished by the retry.
    const retired = await retireLegacyArea({ supabase, clientId: input.clientId, sessionId: input.sessionId, blockId: old.id });
    if (!retired.ok) return { ok: false, error: MULTIPLEX_CONVERT_PARTIAL, partial: true };
    if (retired.latePass) return { ok: true, newBlockId, notice: MULTIPLEX_CONVERT_LATE_PASS };
  }
  return { ok: true, newBlockId };
}

/**
 * THE ONE RETIRE, photo-safe: void the area's live passes, retire the block alone, then re-check for a pass added in between and void it too. Never the 0123
 * area-remove (it voids block-scoped photos). Every step is safe to repeat. Returns false when a step failed (a retry finishes the rest).
 */
async function retireLegacyArea(input: { supabase: Awaited<ReturnType<typeof createClient>>; clientId: string; sessionId: string; blockId: string }): Promise<{ ok: boolean; latePass: boolean }> {
  // Returns how many live passes it voided (null when a step failed).
  const voidLive = async (): Promise<number | null> => {
    const { data: live, error } = await input.supabase.from("electrolysis_entries").select("id").eq("block_id", input.blockId).is("deleted_at", null);
    if (error) return null;
    let voided = 0;
    for (const e of live ?? []) {
      const form = new FormData();
      form.set("id", String(e.id));
      form.set("session_id", input.sessionId);
      form.set("client_id", input.clientId);
      form.set("reason", MULTIPLEX_CONVERT_RETIRE_REASON);
      try {
        await deleteElectrolysisEntryAction(form);
        voided += 1;
      } catch (err) {
        // Already voided (a retry, or another tab) is the state we want. Anything else stops here.
        if (!(err instanceof Error && /already been removed/i.test(err.message))) return null;
      }
    }
    return voided;
  };
  if ((await voidLive()) === null) return { ok: false, latePass: false };
  // An unreadable (or missing) state is NOT "already retired": report it so the press is retried, never success with the old area still live.
  const { data: blk, error: blkErr } = await input.supabase.from("session_blocks").select("deleted_at").eq("id", input.blockId).maybeSingle();
  if (blkErr || !blk) return { ok: false, latePass: false };
  if (blk.deleted_at === null) {
    const r = await softDeleteSessionBlockAction({ clientId: input.clientId, sessionId: input.sessionId, blockId: input.blockId, reason: MULTIPLEX_CONVERT_RETIRE_REASON });
    if (!r.ok) return { ok: false, latePass: false };
  }
  // A pass added to the area between the void loop and the retire would stay live on a retired block: void it now, and say so.
  const late = await voidLive();
  if (late === null) return { ok: false, latePass: false };
  return { ok: true, latePass: late > 0 };
}

/**
 * FINISH an interrupted switch: RETIRE-ONLY, it NEVER creates. The server proves the twin is live, native MultiPlex, in this session and studio, and LATER than the
 * legacy area, and that the legacy area is live with no machine identity. Only then is the legacy area retired by the same photo-safe route.
 */
export async function finishMultiplexSwitchAction(input: { clientId: string; sessionId: string; legacyBlockId: string; twinBlockId: string }): Promise<{ ok: true; notice?: string } | { ok: false; error: string }> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) return { ok: false, error: "Inactive practitioners cannot log sessions." };
  try {
    await assertSessionForClient(studio.id, input.clientId, input.sessionId);
  } catch (cause) {
    if (cause instanceof SessionLineageError) return { ok: false, error: MULTIPLEX_FINISH_REFUSED };
    throw cause;
  }
  const supabase = await createClient();
  const { data: rows, error } = await supabase
    .from("session_blocks")
    .select("id, session_id, studio_id, sort_order, deleted_at, delete_reason, machine_profile_id, studio_machine_id, machine_mode_key, probe_key, probe_lot_number, primary_area, side")
    .eq("studio_id", studio.id)
    .eq("session_id", input.sessionId)
    .in("id", [input.legacyBlockId, input.twinBlockId]);
  if (error) return { ok: false, error: MULTIPLEX_FINISH_REFUSED };
  const legacy = (rows ?? []).find((r) => r.id === input.legacyBlockId);
  const twin = (rows ?? []).find((r) => r.id === input.twinBlockId);
  if (
    !legacy || !twin || legacy.id === twin.id ||
    legacy.machine_profile_id !== null || legacy.studio_machine_id !== null ||
    (legacy.deleted_at !== null && legacy.delete_reason !== MULTIPLEX_CONVERT_RETIRE_REASON) ||
    twin.deleted_at !== null || twin.machine_profile_id !== XCELL_PUR_PROFILE_ID || twin.machine_mode_key !== XCELL_MULTIPLEX_MODE_KEY ||
    !(Number(twin.sort_order) > Number(legacy.sort_order))
  ) {
    return { ok: false, error: MULTIPLEX_FINISH_REFUSED };
  }
  // The twin must be a look-alike in substance too: the same probe and lot, and the same body areas (read here, not trusted from the browser).
  if (carriedProbeKey(legacy) !== carriedProbeKey(twin) || legacy.probe_lot_number !== twin.probe_lot_number) return { ok: false, error: MULTIPLEX_FINISH_REFUSED };
  const { data: areaRows, error: areaErr } = await supabase.from("session_block_areas").select("session_block_id, area, laterality").in("session_block_id", [legacy.id, twin.id]);
  if (areaErr) return { ok: false, error: MULTIPLEX_FINISH_REFUSED };
  const withRows = (b: { id: string; primary_area: string | null; side: string | null }) => ({ ...b, structured_areas: (areaRows ?? []).filter((r) => r.session_block_id === b.id).map((r) => ({ area: r.area as string, laterality: r.laterality as string })) });
  if (areaSignature(withRows(legacy)) === "" || areaSignature(withRows(legacy)) !== areaSignature(withRows(twin))) return { ok: false, error: MULTIPLEX_FINISH_REFUSED };
  const retired = await retireLegacyArea({ supabase, clientId: input.clientId, sessionId: input.sessionId, blockId: legacy.id });
  if (retired.ok && retired.latePass) return { ok: true, notice: MULTIPLEX_CONVERT_LATE_PASS };
  return retired.ok ? { ok: true } : { ok: false, error: "The earlier area could not be fully removed yet. Nothing new was made. Press Remove this earlier area again to finish." };
}

/** How many live photos are attached to this area, for the panel's line about them. Read-only. */
export async function areaPhotoCountAction(input: { clientId: string; sessionId: string; blockId: string }): Promise<{ ok: true; count: number } | { ok: false }> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) return { ok: false };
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
