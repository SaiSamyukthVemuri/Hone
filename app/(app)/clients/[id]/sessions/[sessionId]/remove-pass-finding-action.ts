"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { resolveWritingIdentity } from "@/lib/supabase/writing-identity";
import { assertSessionForClient } from "@/lib/sessions/session-lineage";
import { CUSTOM_PREFIX, customFinding } from "@/lib/sessions/finding-options";
import { isStaleBlockVersion } from "@/lib/sessions/block-command-errors";

type Target = {
  clientId: string;
  sessionId: string;
  blockId: string;
  entryId: string;
  expectedUpdatedAt: string;
  finding: string;
};

const stale = { ok: false, error: "This pass changed or could not be loaded. Reload the chart before editing." } as const;
const unknownSave = { ok: false, error: "Could not confirm the save. Reload and check this pass before trying again." } as const;

// 0166 calls update_session_block_with_areas. Missing keys in its block
// projection clear columns. Read every owned field from the version being
// edited. The extra fields, area set and legacy probe data stay untouched.
const blockFields = [
  "mode", "apilus_modality", "energy_level", "minutes_performed", "machine_frequency",
  "probe_lot_number", "probe_lot_confirmed", "probe_inventory_item_id",
  "primary_area", "side", "custom_area_detail", "probe_key", "probe_brand",
  "probe_material", "probe_piece_type", "probe_shank", "probe_size_value",
  "probe_length", "probe_label", "tolerance_rating", "reaction_type", "reaction_notes",
  "caution_for_next_session", "caution_note", "numbing_status", "numbing_notes",
] as const;

// Pass readings can differ from both the first entry and the block. The
// existing command replaces these fields, including literal pass comments.
const passFields = [
  "mode", "pulse_count", "pulse_delay_seconds", "comments", "apilus_modality",
  "energy_level", "minutes_performed", "machine_frequency", "hairs_treated",
  "galvanic_ma", "galvanic_duration_seconds", "thermolysis_intensity_percent",
  "thermolysis_duration_seconds", "units_of_lye",
] as const;

function complete(row: unknown, fields: readonly string[]): row is Record<string, unknown> {
  return typeof row === "object" && row !== null &&
    fields.every((key) => Object.hasOwn(row, key) && (row as Record<string, unknown>)[key] !== undefined);
}

export async function removePassFindingAction(input: Target): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!input || ![input.clientId, input.sessionId, input.blockId, input.entryId, input.expectedUpdatedAt]
      .every((value) => typeof value === "string" && value.trim().length > 0) ||
      typeof input.finding !== "string" || !input.finding.startsWith(CUSTOM_PREFIX) ||
      customFinding(input.finding.slice(CUSTOM_PREFIX.length)) !== input.finding) return stale;

  const identity = await resolveWritingIdentity();
  if (!identity.ok) return { ok: false, error: identity.error };
  const { practitioner, studio } = identity.value;
  if (!practitioner.active || !["owner", "practitioner"].includes(practitioner.role)) {
    return { ok: false, error: "Only active practitioners can edit sessions." };
  }

  let attempted = false;
  try {
    await assertSessionForClient(studio.id, input.clientId, input.sessionId);
    const db = await createClient();
    const readPass = () => db.from("electrolysis_entries")
      .select(["observation_chips", ...passFields].join(","))
      .eq("id", input.entryId).eq("block_id", input.blockId)
      .eq("session_id", input.sessionId).is("deleted_at", null).maybeSingle();
    const blockRead = await db.from("session_blocks")
      .select(["updated_at", ...blockFields].join(","))
      .eq("id", input.blockId).eq("studio_id", studio.id)
      .eq("session_id", input.sessionId).is("deleted_at", null).maybeSingle();
    const block: unknown = blockRead.data;
    if (blockRead.error || !complete(block, blockFields) || block.updated_at !== input.expectedUpdatedAt) return stale;
    const passRead = await readPass();
    const pass: unknown = passRead.data;
    if (passRead.error || !complete(pass, passFields)) return stale;

    const original = Object.fromEntries(passFields.map((key) => [key, pass[key]]));
    const raw = pass.observation_chips;
    if (!Array.isArray(raw) || !raw.every((value) => typeof value === "string")) return stale;
    // Remove exactly one literal custom token. Never normalize, drop unknown
    // legacy chips or infer a replacement from the notes.
    const chips = raw.filter((value) => value !== input.finding);
    if (chips.length !== raw.length - 1) return stale;

    attempted = true;
    const { data, error } = await db.rpc("update_block_with_entry", {
      p_session_id: input.sessionId, p_client_id: input.clientId,
      p_block_id: input.blockId, p_expected_updated_at: input.expectedUpdatedAt,
      p_block: Object.fromEntries(blockFields.map((key) => [key, block[key]])),
      p_block_extra: {}, p_areas: null, p_with_entry: true, p_entry_id: input.entryId,
      p_area: null, p_areas_list: null, p_probe_size: null, p_probe_lot_id: null, p_probe_type: null,
      ...Object.fromEntries(passFields.map((key) => ["p_" + key, original[key]])),
      p_observation_chips: chips,
    });
    if (error && isStaleBlockVersion(error)) return stale;
    if (error || !Array.isArray(data) || data.length !== 1 ||
        data[0]?.block_id !== input.blockId || data[0]?.entry_id !== input.entryId) return unknownSave;

    const saved = await readPass();
    const row: unknown = saved.data;
    if (saved.error || !complete(row, passFields) || passFields.some((key) => row[key] !== original[key]) ||
        JSON.stringify(row.observation_chips) !== JSON.stringify(chips)) return unknownSave;
    revalidatePath(`/clients/${input.clientId}/sessions/${input.sessionId}`);
    revalidatePath(`/clients/${input.clientId}`);
    return { ok: true };
  } catch {
    return attempted ? unknownSave : stale;
  }
}
