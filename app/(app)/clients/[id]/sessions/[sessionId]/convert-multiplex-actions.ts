"use server";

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
  multiplexConvertKey,
} from "@/lib/machines/multiplex-convert";
import { areaSignature, buildLegacyCarry, carriedProbeKey } from "@/lib/machines/legacy-area-shape";
import { createTreatmentAreaWithEntryAction, softDeleteSessionBlockAction } from "./block-actions";
import { deleteElectrolysisEntryAction } from "./actions";

export type ConvertToMultiplexResult =
  | { ok: true; newBlockId: string; notice?: string }
  | { ok: false; error: string; partial?: boolean; nextGeneration?: number };

type OldBlock = {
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
  multiplexDeviceId: string;
  generation?: number;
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
  const { data: oldRow, error: oldErr } = await supabase
    .from("session_blocks")
    .select(
      "id, session_id, deleted_at, delete_reason, machine_profile_id, studio_machine_id, minutes_performed, probe_key, probe_label, probe_type, probe_size, primary_area, side, custom_area_detail, block_name, block_notes, probe_lot_number, probe_inventory_item_id, probe_lot_confirmed, tolerance_rating, reaction_type, reaction_notes, caution_for_next_session, caution_note, numbing_status, numbing_notes",
    )
    .eq("studio_id", studio.id)
    .eq("id", input.blockId)
    .maybeSingle();
  if (oldErr || !oldRow) return { ok: false, error: MULTIPLEX_CONVERT_FAILED };
  const old = oldRow as unknown as OldBlock;
  if (old.session_id !== input.sessionId) return { ok: false, error: MULTIPLEX_CONVERT_FAILED };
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
  const { payload } = buildLegacyCarry(
    { ...old, structured_areas: (areaRows ?? []).map((a) => ({ area: a.area as string, laterality: a.laterality as never })) },
    (entryRows ?? []) as never,
  );
  if (payload.probeInventoryItemId) {
    const { data: item, error: itemErr } = await supabase
      .from("record_keeping_sterile_items")
      .select("lot_number, probe_key, expiry_date, date_discarded")
      .eq("studio_id", studio.id)
      .eq("id", payload.probeInventoryItemId)
      .maybeSingle();
    const todayIso = new Date().toISOString().slice(0, 10);
    const lotSame = !itemErr && !!item && String(item.lot_number ?? "").trim() === String(old.probe_lot_number ?? "").trim() && String(item.lot_number ?? "").trim() !== "";
    const probeSame = !!item && String(item.probe_key ?? "").trim() === String(payload.probeOptionKey ?? "").trim() && String(payload.probeOptionKey ?? "").trim() !== "";
    const notCurrent = !!item && (item.date_discarded != null || (item.expiry_date != null && String(item.expiry_date) < todayIso));
    if (!(lotSame && probeSame && (!notCurrent || payload.probeLotConfirmed))) payload.probeInventoryItemId = null;
  }
  if (old.deleted_at !== null && old.delete_reason !== MULTIPLEX_CONVERT_RETIRE_REASON) {
    return { ok: false, error: MULTIPLEX_CONVERT_FAILED };
  }

  const created = await createTreatmentAreaWithEntryAction({
    clientId: input.clientId,
    sessionId: input.sessionId,
    mode: null,
    apilusModality: null,
    energyLevel: null,
    machineFrequency: null,
    ...payload,
    createKey: multiplexConvertKey(old.id, Math.max(0, Math.trunc(input.generation ?? 0))),
    machineIdentity: { machineId: input.multiplexDeviceId, modeKey: XCELL_MULTIPLEX_MODE_KEY, profileId: XCELL_PUR_PROFILE_ID },
  });
  if (!created.ok) {
    if (/already used|save key|retry key/i.test(created.error)) return { ok: false, error: MULTIPLEX_CONVERT_CHANGED, nextGeneration: Math.max(0, Math.trunc(input.generation ?? 0)) + 1 };
    return { ok: false, error: created.error, ...(created.unresolved ? { partial: true } : {}) };
  }
  const newBlockId = created.block.id;

  const { data: made, error: madeErr } = await supabase.from("session_blocks").select("id, deleted_at").eq("studio_id", studio.id).eq("id", newBlockId).maybeSingle();
  if (madeErr || !made) return { ok: false, error: MULTIPLEX_CONVERT_UNKNOWN, partial: true };
  if (made.deleted_at !== null) {
    return { ok: false, error: MULTIPLEX_CONVERT_NEW_AREA_REMOVED, nextGeneration: Math.max(0, Math.trunc(input.generation ?? 0)) + 1 };
  }

  {
    const retired = await retireLegacyArea({ supabase, clientId: input.clientId, sessionId: input.sessionId, blockId: old.id });
    if (!retired.ok) return { ok: false, error: MULTIPLEX_CONVERT_PARTIAL, partial: true };
    if (retired.latePass) return { ok: true, newBlockId, notice: MULTIPLEX_CONVERT_LATE_PASS };
  }
  return { ok: true, newBlockId };
}

async function retireLegacyArea(input: { supabase: Awaited<ReturnType<typeof createClient>>; clientId: string; sessionId: string; blockId: string }): Promise<{ ok: boolean; latePass: boolean }> {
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
        if (!(err instanceof Error && /already been removed/i.test(err.message))) return null;
      }
    }
    return voided;
  };
  if ((await voidLive()) === null) return { ok: false, latePass: false };
  const { data: blk, error: blkErr } = await input.supabase.from("session_blocks").select("deleted_at").eq("id", input.blockId).maybeSingle();
  if (blkErr || !blk) return { ok: false, latePass: false };
  if (blk.deleted_at === null) {
    const r = await softDeleteSessionBlockAction({ clientId: input.clientId, sessionId: input.sessionId, blockId: input.blockId, reason: MULTIPLEX_CONVERT_RETIRE_REASON });
    if (!r.ok) return { ok: false, latePass: false };
  }
  const late = await voidLive();
  if (late === null) return { ok: false, latePass: false };
  return { ok: true, latePass: late > 0 };
}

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
  if (carriedProbeKey(legacy) !== carriedProbeKey(twin) || legacy.probe_lot_number !== twin.probe_lot_number) return { ok: false, error: MULTIPLEX_FINISH_REFUSED };
  const { data: areaRows, error: areaErr } = await supabase.from("session_block_areas").select("session_block_id, area, laterality").in("session_block_id", [legacy.id, twin.id]);
  if (areaErr) return { ok: false, error: MULTIPLEX_FINISH_REFUSED };
  const withRows = (b: { id: string; primary_area: string | null; side: string | null }) => ({ ...b, structured_areas: (areaRows ?? []).filter((r) => r.session_block_id === b.id).map((r) => ({ area: r.area as string, laterality: r.laterality as string })) });
  if (areaSignature(withRows(legacy)) === "" || areaSignature(withRows(legacy)) !== areaSignature(withRows(twin))) return { ok: false, error: MULTIPLEX_FINISH_REFUSED };
  const retired = await retireLegacyArea({ supabase, clientId: input.clientId, sessionId: input.sessionId, blockId: legacy.id });
  if (retired.ok && retired.latePass) return { ok: true, notice: MULTIPLEX_CONVERT_LATE_PASS };
  return retired.ok ? { ok: true } : { ok: false, error: "The earlier area could not be fully removed yet. Nothing new was made. Press Remove this earlier area again to finish." };
}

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
