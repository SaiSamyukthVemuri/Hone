"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { assertSessionForClient } from "@/lib/sessions/session-lineage";
import { SessionLineageError } from "@/lib/sessions/session-lineage";
import { findProbeOptionByKey } from "@/lib/probes";
import { normalizeChips } from "@/lib/observation-chips";
import { INITIAL_SAVE_UNRESOLVED } from "@/lib/machines/pending-setup";
import {
  isDefinitiveDatabaseAnswer,
  isMissingCommand,
  MACHINE_CHOICE_NOT_STORABLE_YET,
} from "@/lib/machines/save-attempt";
import { validateSubmittedReadings } from "@/lib/machines/validate-submitted-readings";
import { catalogueForRuntime } from "@/lib/machines/synthetic-profile";
import { checkIdentityChoice } from "@/lib/machines/identity-choice";
import { isCanonicalRetryKey, NON_CANONICAL_KEY_MESSAGE } from "@/lib/machines/retry-key";
import { ensureUnspecifiedMachine, isUnspecifiedDeviceId, listUnspecifiedMachines } from "@/lib/machines/unspecified-machine";
import { createReceiptLookup, guardXcellRollout } from "@/lib/machines/xcell-rollout-guard";
import { currentProfile } from "@/lib/machines/profile-contract";
import { resolveWritingIdentity } from "@/lib/supabase/writing-identity";
import { listStudioDevices } from "@/lib/machines/studio-devices";
import type {
  MachineDb,
  ReadingSubmission,
  SetupSubmissionGroup,
} from "@/lib/machines/machine-queries";
import { resolveProbeInventorySelection } from "@/lib/record-keeping/probe-inventory-validation";
import { validateTreatmentArea } from "@/lib/sessions/area-validation";
import {
  isLaterality,
  deriveLegacyProjection,
  type BlockArea,
  type Laterality,
} from "@/lib/sessions/block-areas";
import {
  isNumbingStatus,
  isReactionType,
  isToleranceRating,
  normalizeNumbingNotes,
  type NumbingStatus,
  type ReactionType,
} from "@/lib/sessions/clinical-response";
import {
  PULSE_COUNT_DEFAULT,
  PULSE_COUNT_MAX,
  PULSE_COUNT_MIN,
  PULSE_DELAY_MIN,
  PULSE_DELAY_MAX,
  PULSE_DELAY_RANGE_ERROR,
} from "@/lib/constants";
import {
  mapBlockCommandError,
  isStaleBlockVersion,
  GENERIC_BLOCK_COMMAND_ERROR,
} from "@/lib/sessions/block-command-errors";
import type {
  ApilusModality,
  MachineFrequency,
  ProbeType,
  SessionBlock,
  SessionBlockSide,
  SessionMode,
} from "@/lib/types/database";

const PRIMARY_AREA_MAX = 60;
const CUSTOM_AREA_DETAIL_MAX = 60;
const SIDE_VALUES: ReadonlyArray<SessionBlockSide> = [
  "center",
  "left",
  "right",
  "bilateral",
  "n/a",
];
function isSide(v: string): v is SessionBlockSide {
  return (SIDE_VALUES as ReadonlyArray<string>).includes(v);
}

type ClinicalResponseInput = {
  toleranceRating?: number | null;
  reactionType?: string | null;
  reactionNotes?: string | null;
  cautionForNextSession?: boolean;
  cautionNote?: string | null;
  numbingStatus?: string | null;
  numbingNotes?: string | null;
};

type ClinicalResponseColumns = {
  tolerance_rating: number | null;
  reaction_type: ReactionType | null;
  reaction_notes: string | null;
  caution_for_next_session: boolean;
  caution_note: string | null;
  numbing_status: NumbingStatus | null;
  numbing_notes: string | null;
};

function normalizeClinicalResponse(
  input: ClinicalResponseInput,
):
  | { ok: true; columns: ClinicalResponseColumns }
  | { ok: false; error: string } {
  const rating = input.toleranceRating ?? null;
  if (rating !== null && !isToleranceRating(rating)) {
    return {
      ok: false,
      error: "Tolerance rating must be a whole number from 1 to 5.",
    };
  }
  const reaction = input.reactionType || null;
  if (reaction !== null && !isReactionType(reaction)) {
    return { ok: false, error: "Pick a skin response from the list." };
  }
  const reactionNotes = input.reactionNotes?.trim() || null;
  const cautionNote = input.cautionNote?.trim() || null;
  const cautionFlag = Boolean(input.cautionForNextSession) || cautionNote !== null;
  const numbing = input.numbingStatus || null;
  if (numbing !== null && !isNumbingStatus(numbing)) {
    return { ok: false, error: "Pick a numbing option from the list." };
  }
  const numbingNotes = normalizeNumbingNotes(numbing, input.numbingNotes);
  return {
    ok: true,
    columns: {
      tolerance_rating: rating,
      reaction_type: reaction,
      reaction_notes: reactionNotes,
      caution_for_next_session: cautionFlag,
      caution_note: cautionNote,
      numbing_status: numbing,
      numbing_notes: numbingNotes,
    },
  };
}

type StructuredArea = {
  primary_area: string | null;
  side: SessionBlockSide | null;
  custom_area_detail: string | null;
};

function normalizeStructuredArea(input: {
  primaryArea?: string | null;
  side?: string | null;
  customAreaDetail?: string | null;
  areaIsCustom?: boolean;
}): { ok: true; value: StructuredArea } | { ok: false; error: string } {
  const areaCheck = validateTreatmentArea(
    input.primaryArea,
    input.areaIsCustom ?? false,
    PRIMARY_AREA_MAX,
  );
  if (!areaCheck.ok) return { ok: false, error: areaCheck.error };
  const primary_area = areaCheck.value;

  const rawSide = (input.side ?? "").trim();
  let side: SessionBlockSide | null = null;
  if (rawSide.length > 0) {
    if (!isSide(rawSide)) {
      return { ok: false, error: "Side must be center, left, right, bilateral, or n/a." };
    }
    side = rawSide;
  }

  const rawDetail = (input.customAreaDetail ?? "").trim();
  if (rawDetail.length > CUSTOM_AREA_DETAIL_MAX) {
    return {
      ok: false,
      error: `Specifics must be ${CUSTOM_AREA_DETAIL_MAX} characters or fewer.`,
    };
  }
  const custom_area_detail = rawDetail.length === 0 ? null : rawDetail;

  return { ok: true, value: { primary_area, side, custom_area_detail } };
}

const AREA_MAX = 60;

export type AreaSetInput = ReadonlyArray<{ area?: string | null; laterality?: string | null }>;

function normalizeAreaSet(
  input: AreaSetInput,
): { ok: true; value: BlockArea[] } | { ok: false; error: string } {
  const out: BlockArea[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    const area = (raw.area ?? "").trim();
    if (area.length === 0) continue;
    if (area.length > AREA_MAX) {
      return { ok: false, error: `Treatment area must be ${AREA_MAX} characters or fewer.` };
    }
    const lat = raw.laterality ?? "";
    if (!isLaterality(lat)) {
      return { ok: false, error: "Choose a side for every selected area." };
    }
    const key = area.toLowerCase() + ":" + lat;
    if (seen.has(key)) {
      return { ok: false, error: `"${area}" is selected twice with the same side.` };
    }
    seen.add(key);
    out.push({ area, laterality: lat as Laterality });
  }
  return { ok: true, value: out };
}

type ProbeColumns = {
  probe_key: string | null;
  probe_brand: string | null;
  probe_material: string | null;
  probe_piece_type: string | null;
  probe_shank: string | null;
  probe_size_value: string | null;
  probe_length: string | null;
  probe_label: string | null;
};

const EMPTY_PROBE_COLUMNS: ProbeColumns = {
  probe_key: null,
  probe_brand: null,
  probe_material: null,
  probe_piece_type: null,
  probe_shank: null,
  probe_size_value: null,
  probe_length: null,
  probe_label: null,
};

function resolveStructuredProbe(
  key: string | null | undefined,
): { ok: true; columns: ProbeColumns } | { ok: false; error: string } {
  const trimmed = (key ?? "").trim();
  if (trimmed.length === 0) {
    return { ok: true, columns: { ...EMPTY_PROBE_COLUMNS } };
  }
  const option = findProbeOptionByKey(trimmed);
  if (!option) {
    return {
      ok: false,
      error: "That probe is not a recognized option. Pick one from the list.",
    };
  }
  return {
    ok: true,
    columns: {
      probe_key: option.key,
      probe_brand: option.brand,
      probe_material: option.material,
      probe_piece_type: option.pieceType,
      probe_shank: option.shank,
      probe_size_value: option.size,
      probe_length: option.length,
      probe_label: option.displayLabel,
    },
  };
}

export type BlockResult =
  | { ok: true; block: SessionBlock }
  /**
   * `unresolved` means THE SAVE MAY HAVE COMMITTED, and the caller must treat
   * it as a held retry rather than a failure: freeze the payload, keep the
   * key, and offer Save again unchanged.
   *
   * It is set when the command returned a block id and a LATER step failed -
   * a lost answer rather than a failed save. Without it the form reported an
   * ordinary error, dropped the key and left the fields editable, so the
   * retry met the digest as a mismatch and the way out looked like
   * cancel-and-recreate: a duplicate area (Codex, #860 4296709051).
   *
   * Optional, because only the withSetup path binds a retry key; a create
   * without settings has no safe retry to offer.
   */
  | { ok: false; error: string; unresolved?: boolean };

function hasSetupReceipt(setup: unknown): boolean {
  if (typeof setup !== "object" || setup === null) return false;
  const id = (setup as { submission_id?: unknown }).submission_id;
  return typeof id === "string" && id.trim().length > 0;
}

export type CreateBlockInput = {
  clientId: string;
  sessionId: string;
  blockName?: string | null;
  blockNotes?: string | null;
  mode?: SessionMode | null;
  apilusModality?: ApilusModality | null;
  energyLevel?: number | null;
  minutesPerformed?: number | null;
  probeType?: ProbeType | null;
  probeSize?: string | null;
  machineFrequency?: MachineFrequency | null;
  primaryArea?: string | null;
  side?: string | null;
  customAreaDetail?: string | null;
  areaIsCustom?: boolean;
  probeOptionKey?: string | null;
};

async function rememberMachineFrequencyDefault(
  studioId: string,
  frequency: MachineFrequency | null | undefined,
): Promise<void> {
  if (frequency !== "13.56 MHz" && frequency !== "27.12 MHz") return;
  try {
    const supabase = await createClient();
    await supabase.rpc("set_own_default_machine_frequency", {
      p_studio_id: studioId,
      p_frequency: frequency,
    });
  } catch {
    // BEST EFFORT, deliberately unchanged: this is a UI convenience default and
    // the clinical block row has already saved. A preference failure must never
    // fail or roll back a successful clinical write.
  }
}

export async function createSessionBlockAction(
  input: CreateBlockInput,
): Promise<BlockResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return { ok: false, error: "Inactive practitioners cannot create blocks." };
  }
  await assertSessionForClient(studio.id, input.clientId, input.sessionId);

  const areaCheck = normalizeStructuredArea({
    primaryArea: input.primaryArea ?? null,
    side: input.side ?? null,
    customAreaDetail: input.customAreaDetail ?? null,
    areaIsCustom: input.areaIsCustom ?? false,
  });
  if (!areaCheck.ok) return areaCheck;

  const probeCheck = resolveStructuredProbe(input.probeOptionKey);
  if (!probeCheck.ok) return probeCheck;

  const supabase = await createClient();

  const { data: created, error } = await supabase.rpc("create_block_with_entry", {
    p_session_id: input.sessionId,
    p_client_id: input.clientId,
    p_block: {
      block_name: input.blockName ?? null,
      mode: input.mode ?? null,
      apilus_modality: input.apilusModality ?? null,
      energy_level: input.energyLevel ?? null,
      minutes_performed: input.minutesPerformed ?? null,
      machine_frequency: input.machineFrequency ?? null,
      primary_area: areaCheck.value.primary_area,
      side: areaCheck.value.side,
      custom_area_detail: areaCheck.value.custom_area_detail,
      ...probeCheck.columns,
    },
    p_block_extra: {
      ...(input.blockNotes !== undefined ? { block_notes: input.blockNotes ?? null } : {}),
      ...(input.probeType !== undefined ? { probe_type: input.probeType ?? null } : {}),
      ...(input.probeSize !== undefined ? { probe_size: input.probeSize ?? null } : {}),
    },
    p_areas: [],
    p_with_entry: false,
    p_area: null,
    p_areas_list: null,
    p_probe_size: null,
    p_probe_lot_id: null,
    p_mode: null,
    p_pulse_count: null,
    p_pulse_delay_seconds: null,
    p_comments: null,
    p_observation_chips: null,
    p_apilus_modality: null,
    p_energy_level: null,
    p_minutes_performed: null,
    p_probe_type: null,
    p_machine_frequency: null,
    p_hairs_treated: null,
    p_galvanic_ma: null,
    p_galvanic_duration_seconds: null,
    p_thermolysis_intensity_percent: null,
    p_thermolysis_duration_seconds: null,
    p_units_of_lye: null,
  });
  if (error) return { ok: false, error: mapBlockCommandError(error) };

  const newBlockId = Array.isArray(created)
    ? (created[0] as { block_id?: string } | undefined)?.block_id
    : (created as { block_id?: string } | null)?.block_id;
  if (!newBlockId) return { ok: false, error: GENERIC_BLOCK_COMMAND_ERROR };

  const { data, error: readErr } = await supabase
    .from("session_blocks")
    .select("*")
    .eq("id", newBlockId)
    .single();
  if (readErr || !data) return { ok: false, error: GENERIC_BLOCK_COMMAND_ERROR };

  revalidatePath(`/clients/${input.clientId}/sessions/${input.sessionId}`);
  return { ok: true, block: data as SessionBlock };
}

export type UpdateBlockInput = {
  clientId: string;
  sessionId: string;
  blockId: string;
  patch: Partial<
    Pick<
      SessionBlock,
      | "block_name"
      | "block_notes"
      | "mode"
      | "apilus_modality"
      | "energy_level"
      | "minutes_performed"
      | "probe_type"
      | "probe_size"
      | "machine_frequency"
      | "started_at"
      | "ended_at"
      // Body Chart v1 Phase B: structured-area columns are patchable so
      // a follow-up inline editor can mutate them. block_name remains
      // independent; this action never derives one from the other.
      | "primary_area"
      | "side"
      | "custom_area_detail"
    >
  >;
  probeOptionKey?: string | null;
  areaIsCustom?: boolean;
};

export async function updateSessionBlockAction(
  input: UpdateBlockInput,
): Promise<BlockResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return { ok: false, error: "Inactive practitioners cannot edit blocks." };
  }
  await assertSessionForClient(studio.id, input.clientId, input.sessionId);

  const PATCHABLE_BLOCK_COLUMNS = new Set<string>([
    "block_name",
    "block_notes",
    "mode",
    "apilus_modality",
    "energy_level",
    "minutes_performed",
    "probe_type",
    "probe_size",
    "machine_frequency",
    "started_at",
    "ended_at",
    "primary_area",
    "side",
    "custom_area_detail",
  ]);
  const patch: Partial<SessionBlock> = {};
  for (const [k, v] of Object.entries(input.patch)) {
    if (PATCHABLE_BLOCK_COLUMNS.has(k)) {
      (patch as Record<string, unknown>)[k] = v;
    }
  }
  const wantsArea =
    "primary_area" in patch ||
    "side" in patch ||
    "custom_area_detail" in patch;
  let normalizedPatch: Partial<SessionBlock> = patch;
  if (wantsArea) {
    const areaCheck = normalizeStructuredArea({
      primaryArea: patch.primary_area ?? null,
      side: patch.side ?? null,
      customAreaDetail: patch.custom_area_detail ?? null,
      areaIsCustom: input.areaIsCustom ?? false,
    });
    if (!areaCheck.ok) return areaCheck;
    normalizedPatch = {
      ...patch,
      ...("primary_area" in patch
        ? { primary_area: areaCheck.value.primary_area }
        : {}),
      ...("side" in patch ? { side: areaCheck.value.side } : {}),
      ...("custom_area_detail" in patch
        ? { custom_area_detail: areaCheck.value.custom_area_detail }
        : {}),
    };
  }

  if (input.probeOptionKey !== undefined) {
    const probeCheck = resolveStructuredProbe(input.probeOptionKey);
    if (!probeCheck.ok) return probeCheck;
    normalizedPatch = { ...normalizedPatch, ...probeCheck.columns };
  }

  const supabase = await createClient();

  const { data: current, error: readErr } = await supabase
    .from("session_blocks")
    .select("*")
    .eq("id", input.blockId)
    .eq("studio_id", studio.id)
    .eq("session_id", input.sessionId)
    .is("deleted_at", null)
    .maybeSingle();
  if (readErr || !current) {
    return { ok: false, error: "That settings block could not be found in this session." };
  }
  const before = current as SessionBlock;

  const shared: Record<string, unknown> = {
    mode: before.mode,
    apilus_modality: before.apilus_modality,
    energy_level: before.energy_level,
    minutes_performed: before.minutes_performed,
    machine_frequency: before.machine_frequency,
    probe_lot_number: before.probe_lot_number,
    probe_lot_confirmed: before.probe_lot_confirmed,
    probe_inventory_item_id: before.probe_inventory_item_id,
    primary_area: before.primary_area,
    side: before.side,
    custom_area_detail: before.custom_area_detail,
    probe_key: before.probe_key,
    probe_brand: before.probe_brand,
    probe_material: before.probe_material,
    probe_piece_type: before.probe_piece_type,
    probe_shank: before.probe_shank,
    probe_size_value: before.probe_size_value,
    probe_length: before.probe_length,
    probe_label: before.probe_label,
    tolerance_rating: before.tolerance_rating,
    reaction_type: before.reaction_type,
    reaction_notes: before.reaction_notes,
    caution_for_next_session: before.caution_for_next_session,
    caution_note: before.caution_note,
    numbing_status: before.numbing_status,
    numbing_notes: before.numbing_notes,
  };
  const EXTRA_KEYS = [
    "block_name",
    "block_notes",
    "probe_type",
    "probe_size",
    "started_at",
    "ended_at",
  ] as const;
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(normalizedPatch)) {
    if ((EXTRA_KEYS as readonly string[]).includes(k)) extra[k] = v;
    else if (k in shared) shared[k] = v;
  }

  const { error } = await supabase.rpc("update_block_with_entry", {
    p_session_id: input.sessionId,
    p_client_id: input.clientId,
    p_block_id: input.blockId,
    p_block: shared,
    p_block_extra: extra,
    p_areas: [],
    p_expected_updated_at: before.updated_at,
    p_with_entry: false,
    p_entry_id: null,
    p_area: null,
    p_areas_list: null,
    p_probe_size: null,
    p_probe_lot_id: null,
    p_mode: null,
    p_pulse_count: null,
    p_pulse_delay_seconds: null,
    p_comments: null,
    p_observation_chips: null,
    p_apilus_modality: null,
    p_energy_level: null,
    p_minutes_performed: null,
    p_probe_type: null,
    p_machine_frequency: null,
    p_hairs_treated: null,
    p_galvanic_ma: null,
    p_galvanic_duration_seconds: null,
    p_thermolysis_intensity_percent: null,
    p_thermolysis_duration_seconds: null,
    p_units_of_lye: null,
  });
  if (error) return { ok: false, error: mapBlockCommandError(error) };

  const { data: saved, error: savedErr } = await supabase
    .from("session_blocks")
    .select("*")
    .eq("id", input.blockId)
    .single();
  if (savedErr || !saved) {
    return { ok: false, error: GENERIC_BLOCK_COMMAND_ERROR };
  }

  revalidatePath(`/clients/${input.clientId}/sessions/${input.sessionId}`);
  return { ok: true, block: saved as SessionBlock };
}

export type CopyPreviousAreasResult =
  | { ok: true; copiedCount: number }
  | { ok: false; error: string };

export async function copyPreviousSessionAreasAction(input: {
  clientId: string;
  sessionId: string;
  previousSessionId: string;
}): Promise<CopyPreviousAreasResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return { ok: false, error: "Inactive practitioners cannot log sessions." };
  }
  await assertSessionForClient(studio.id, input.clientId, input.sessionId);

  return {
    ok: false,
    error:
      "Copy all areas from last session is temporarily unavailable while we upgrade it to preserve complete settings safely. You can still use Copy settings inside an individual treatment area.",
  };
}

export type SoftDeleteBlockInput = {
  clientId: string;
  sessionId: string;
  blockId: string;
  reason: string;
};

export type SoftDeleteResult = { ok: true } | { ok: false; error: string };

export async function softDeleteSessionBlockAction(
  input: SoftDeleteBlockInput,
): Promise<SoftDeleteResult> {
  const reason = input.reason.trim();
  if (reason.length < 10) {
    return { ok: false, error: "Reason must be at least 10 characters." };
  }
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return { ok: false, error: "Inactive practitioners cannot delete blocks." };
  }
  await assertSessionForClient(studio.id, input.clientId, input.sessionId);

  const supabase = await createClient();
  const { error } = await supabase.rpc("soft_delete_session_block", {
    p_session_id: input.sessionId,
    p_client_id: input.clientId,
    p_block_id: input.blockId,
    p_reason: reason,
  });
  if (error) return { ok: false, error: mapBlockCommandError(error) };

  revalidatePath(`/clients/${input.clientId}/sessions/${input.sessionId}`);
  return { ok: true };
}

export type RemoveSessionAreaResult =
  | { ok: true; entriesRemoved: number; imagesRemoved: number }
  | { ok: false; error: string };

const AREA_REMOVE_OWN_MESSAGES: ReadonlyArray<string> = [
  "Treatment area not found or not editable",
  "Caller is not an active practitioner in this studio",
  "Finalized records cannot be edited",
  "A reason of at least 10 characters is required",
];

export async function removeSessionAreaAction(
  input: SoftDeleteBlockInput,
): Promise<RemoveSessionAreaResult> {
  const reason = input.reason.trim();
  if (reason.length < 10) {
    return {
      ok: false,
      error: "Please give a reason for removing this area (at least 10 characters).",
    };
  }
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return { ok: false, error: "Inactive practitioners cannot remove areas." };
  }
  await assertSessionForClient(studio.id, input.clientId, input.sessionId);

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("soft_delete_session_area", {
    p_session_id: input.sessionId,
    p_block_id: input.blockId,
    p_reason: reason,
  });
  if (error) {
    const own = error.code === "23514" ? AREA_REMOVE_OWN_MESSAGES.find((m) => m === error.message) : undefined;
    return {
      ok: false,
      error: own ?? "Couldn't remove the area right now. Please try again.",
    };
  }
  const row = Array.isArray(data) ? data[0] : data;
  revalidatePath(`/clients/${input.clientId}/sessions/${input.sessionId}`);
  revalidatePath(`/clients/${input.clientId}`);
  return {
    ok: true,
    entriesRemoved: Number(row?.entries_removed ?? 0),
    imagesRemoved: Number(row?.images_removed ?? 0),
  };
}

export type EntryReadingsInput = {
  pulseCount?: number | null;
  pulseDelaySeconds?: number | null;
  hairsTreated?: number | null;
  comments?: string | null;
  observationChips?: string[] | null;
  galvanicMa?: number | null;
  galvanicDurationSeconds?: number | null;
  thermolysisIntensityPercent?: number | null;
  thermolysisDurationSeconds?: number | null;
  unitsOfLye?: number | null;
};

function clampPulseCount(n: number | null | undefined): number {
  if (n == null || !Number.isFinite(n)) return PULSE_COUNT_DEFAULT;
  return Math.min(PULSE_COUNT_MAX, Math.max(PULSE_COUNT_MIN, Math.trunc(n)));
}

function resolvePulseDelaySeconds(r: EntryReadingsInput): number | null {
  const count = clampPulseCount(r.pulseCount);
  if (count <= 1) return null;
  const v = r.pulseDelaySeconds;
  if (v == null || !Number.isFinite(v)) return null;
  return Math.round(v * 100) / 100;
}

function readingsPresent(r: EntryReadingsInput): boolean {
  return (
    r.hairsTreated != null ||
    r.galvanicMa != null ||
    r.galvanicDurationSeconds != null ||
    r.thermolysisIntensityPercent != null ||
    r.thermolysisDurationSeconds != null ||
    r.unitsOfLye != null ||
    (typeof r.comments === "string" && r.comments.trim().length > 0) ||
    (Array.isArray(r.observationChips) && r.observationChips.length > 0)
  );
}

function normalizedComments(r: EntryReadingsInput): string | null {
  return typeof r.comments === "string" && r.comments.trim().length > 0
    ? r.comments.trim()
    : null;
}

function normalizedChips(r: EntryReadingsInput): string[] {
  return normalizeChips(r.observationChips);
}

const NOTHING_SAVED = "Nothing was saved.";
function rangeText(label: string, min: number, max?: number, whole?: boolean): string {
  const range = max !== undefined ? `between ${min} and ${max}` : `${min} or more`;
  return `${label} must be ${range}${whole ? " (a whole number)" : ""}. ${NOTHING_SAVED}`;
}
function outside(v: number | null | undefined, min: number, max?: number, whole?: boolean): boolean {
  if (v == null) return false;
  return !Number.isFinite(v) || v < min || (max !== undefined && v > max) || (whole === true && !Number.isInteger(v));
}
function validateReadings(
  r: EntryReadingsInput,
): { ok: true } | { ok: false; error: string } {
  const checks: ReadonlyArray<[number | null | undefined, string, number, number | undefined, boolean]> = [
    [r.galvanicMa, "Galvanic mA", 0, undefined, false],
    [r.galvanicDurationSeconds, "Galvanic duration", 0, undefined, true],
    [r.thermolysisDurationSeconds, "Thermolysis duration", 0, undefined, false],
    [r.unitsOfLye, "Units of lye", 0, undefined, false],
    [r.thermolysisIntensityPercent, "Thermolysis intensity", 0, 100, true],
  ];
  for (const [v, label, min, max, whole] of checks) {
    if (outside(v, min, max, whole)) return { ok: false, error: rangeText(label, min, max, whole) };
  }
  if (clampPulseCount(r.pulseCount) > 1 && r.pulseDelaySeconds != null) {
    const d = r.pulseDelaySeconds;
    if (!Number.isFinite(d) || d < PULSE_DELAY_MIN || d > PULSE_DELAY_MAX) {
      return { ok: false, error: `${PULSE_DELAY_RANGE_ERROR} ${NOTHING_SAVED}` };
    }
  }
  return { ok: true };
}

const MINUTES_MAX_SERVER = 1440;
function validateSetupNumbers(
  input: { mode?: string | null; energyLevel?: number | null; minutesPerformed?: number | null },
  r: EntryReadingsInput,
): { ok: true } | { ok: false; error: string } {
  const keepsEnergyLevel = input.mode !== "galv";
  const checks: ReadonlyArray<[number | null | undefined, string, number, number | undefined, boolean]> = [
    [input.energyLevel, "Energy level", 0, undefined, keepsEnergyLevel],
    [input.minutesPerformed, "Minutes", 0, MINUTES_MAX_SERVER, true],
    [r.hairsTreated, "Hairs treated", 0, undefined, true],
    [r.pulseCount, "Pulse count", PULSE_COUNT_MIN, PULSE_COUNT_MAX, true],
  ];
  for (const [v, label, min, max, whole] of checks) {
    if (outside(v, min, max, whole)) return { ok: false, error: rangeText(label, min, max, whole) };
  }
  return { ok: true };
}

function structuredReadingColumns(
  mode: SessionMode | null,
  r: EntryReadingsInput,
): {
  galvanic_ma: number | null;
  galvanic_duration_seconds: number | null;
  thermolysis_intensity_percent: number | null;
  thermolysis_duration_seconds: number | null;
  units_of_lye: number | null;
} {
  const wantGalv = mode === "galv" || mode === "blend";
  const wantThermo = mode === "thermo" || mode === "blend";
  return {
    galvanic_ma: wantGalv ? (r.galvanicMa ?? null) : null,
    galvanic_duration_seconds: wantGalv
      ? (r.galvanicDurationSeconds ?? null)
      : null,
    thermolysis_intensity_percent: wantThermo
      ? (r.thermolysisIntensityPercent ?? null)
      : null,
    thermolysis_duration_seconds: wantThermo
      ? (r.thermolysisDurationSeconds ?? null)
      : null,
    units_of_lye: wantGalv ? (r.unitsOfLye ?? null) : null,
  };
}

function entryMachineSnapshot(input: {
  mode: SessionMode | null;
  apilusModality: ApilusModality | null;
  energyLevel: number | null;
  minutesPerformed: number | null;
  machineFrequency: MachineFrequency | null;
}): {
  mode: SessionMode | null;
  apilus_modality: ApilusModality | null;
  energy_level: number | null;
  minutes_performed: number | null;
  machine_frequency: MachineFrequency | null;
} {
  const isGalv = input.mode === "galv";
  return {
    mode: input.mode,
    apilus_modality: isGalv ? null : input.apilusModality,
    energy_level: isGalv ? null : input.energyLevel,
    minutes_performed: input.minutesPerformed,
    machine_frequency: input.machineFrequency,
  };
}

export type CreateAreaWithEntryInput = {
  clientId: string;
  sessionId: string;
  mode?: SessionMode | null;
  apilusModality?: ApilusModality | null;
  energyLevel?: number | null;
  minutesPerformed?: number | null;
  probeOptionKey?: string | null;
  probeLotNumber?: string | null;
  probeInventoryItemId?: string | null;
  machineFrequency?: MachineFrequency | null;
  primaryArea?: string | null;
  side?: string | null;
  customAreaDetail?: string | null;
  areaIsCustom?: boolean;
  areas?: AreaSetInput;
  readings?: EntryReadingsInput;
  toleranceRating?: number | null;
  reactionType?: string | null;
  reactionNotes?: string | null;
  cautionForNextSession?: boolean;
  cautionNote?: string | null;
  numbingStatus?: string | null;
  numbingNotes?: string | null;
  probeLotConfirmed?: boolean;
  createKey?: string | null;
};

export type InitialSetupInput = {
  machineId: string;
  modeKey: string;
  idempotencyKey: string;
  groups: Array<{
    groupKey: string | null;
    newGroupRef: string | null;
    channels: number[];
    readings: ReadingSubmission[];
  }>;
};

export type MachineIdentityInput = {
  machineId: string | null;
  modeKey: string | null;
  profileId: string | null;
};

export async function createTreatmentAreaWithEntryAction(
  input: CreateAreaWithEntryInput & {
    initialSetup?: InitialSetupInput | null;
    machineIdentity?: MachineIdentityInput | null;
  },
): Promise<BlockResult & { setup?: unknown }> {
  const who = await resolveWritingIdentity();
  if (!who.ok) {
    return { ok: false, error: who.error, unresolved: false };
  }
  const { practitioner, studio } = who.value;
  if (!practitioner.active) {
    return { ok: false, error: "Inactive practitioners cannot log sessions." };
  }
  try {
    await assertSessionForClient(studio.id, input.clientId, input.sessionId);
  } catch (cause) {
    if (cause instanceof SessionLineageError) {
      return {
        ok: false,
        error:
          "This treatment could not be confirmed as this client's. Reload " +
          "the chart before saving again - nothing was recorded.",
      };
    }
    throw cause;
  }

  const areaCheck = normalizeStructuredArea({
    primaryArea: input.primaryArea ?? null,
    side: input.side ?? null,
    customAreaDetail: input.customAreaDetail ?? null,
    areaIsCustom: input.areaIsCustom ?? false,
  });
  if (!areaCheck.ok) return areaCheck;

  const probeCheck = resolveStructuredProbe(input.probeOptionKey);
  if (!probeCheck.ok) return probeCheck;

  const responseCheck = normalizeClinicalResponse(input);
  if (!responseCheck.ok) return responseCheck;

  const areaSetCheck = input.areas !== undefined ? normalizeAreaSet(input.areas) : null;
  if (areaSetCheck && !areaSetCheck.ok) return areaSetCheck;
  const areaRows = areaSetCheck ? areaSetCheck.value : null;
  const proj = areaRows && areaRows.length > 0 ? deriveLegacyProjection(areaRows) : null;
  const blockPrimaryArea = proj
    ? proj.primaryArea
    : areaRows
      ? null
      : areaCheck.value.primary_area;
  const blockSide = proj ? proj.side : areaRows ? null : areaCheck.value.side;
  const blockCustomDetail = areaRows ? null : areaCheck.value.custom_area_detail;

  const readings = input.readings ?? {};
  const area = blockPrimaryArea;

  const readingsCheck = validateReadings(readings);
  if (!readingsCheck.ok) return readingsCheck;
  const setupCheck = validateSetupNumbers(input, readings);
  if (!setupCheck.ok) return setupCheck;

  if (!area && readingsPresent(readings)) {
    return {
      ok: false,
      error: "Choose a treatment area before saving treatment details.",
    };
  }

  const supabase = await createClient();

  const inv = await resolveProbeInventorySelection(supabase, studio.id, {
    probeInventoryItemId: input.probeInventoryItemId ?? null,
    probeKey: probeCheck.columns.probe_key,
    manualLotNumber: input.probeLotNumber ?? null,
    probeLotConfirmed: Boolean(input.probeLotConfirmed),
  });
  if (!inv.ok) return inv;

  const blockFields = {
    block_name: null,
    mode: input.mode ?? null,
    apilus_modality: input.apilusModality ?? null,
    energy_level: input.energyLevel ?? null,
    minutes_performed: input.minutesPerformed ?? null,
    machine_frequency: input.machineFrequency ?? null,
    probe_lot_number: inv.probeLotNumber,
    probe_inventory_item_id: inv.probeInventoryItemId,
    probe_lot_confirmed:
      Boolean(input.probeLotConfirmed) && (inv.probeLotNumber ?? "").trim() !== "",
    primary_area: blockPrimaryArea,
    side: blockSide,
    custom_area_detail: blockCustomDetail,
    ...probeCheck.columns,
    ...responseCheck.columns,
  };

  const snap = entryMachineSnapshot({
    mode: (input.mode ?? null) as SessionMode | null,
    apilusModality: (input.apilusModality ?? null) as ApilusModality | null,
    energyLevel: input.energyLevel ?? null,
    minutesPerformed: input.minutesPerformed ?? null,
    machineFrequency: (input.machineFrequency ?? null) as MachineFrequency | null,
  });
  const readingCols = structuredReadingColumns(
    (input.mode ?? null) as SessionMode | null,
    readings,
  );
  const blockArgs = {
      p_session_id: input.sessionId,
      p_client_id: input.clientId,
      p_block: blockFields,
      p_block_extra: {
        block_notes: null,
        probe_inventory_item_id: inv.probeInventoryItemId,
      },
      p_areas: (areaRows ?? []).map((a, i) => ({
        area: a.area,
        laterality: a.laterality,
        display_order: i,
      })),
      p_with_entry: Boolean(area),
      p_area: area,
      p_areas_list:
        areaRows && areaRows.length > 0 ? areaRows.map((sa) => sa.area) : area ? [area] : null,
      p_probe_size: null,
      p_probe_lot_id: null,
      p_pulse_count: clampPulseCount(readings.pulseCount),
      p_pulse_delay_seconds: resolvePulseDelaySeconds(readings),
      p_comments: normalizedComments(readings),
      p_observation_chips: normalizedChips(readings),
      p_mode: snap.mode,
      p_apilus_modality: snap.apilus_modality,
      p_energy_level: snap.energy_level,
      p_minutes_performed: snap.minutes_performed,
      p_machine_frequency: snap.machine_frequency,
      p_probe_type: null,
      p_hairs_treated: readings.hairsTreated ?? null,
      p_galvanic_ma: readingCols.galvanic_ma,
      p_galvanic_duration_seconds: readingCols.galvanic_duration_seconds,
      p_thermolysis_intensity_percent: readingCols.thermolysis_intensity_percent,
      p_thermolysis_duration_seconds: readingCols.thermolysis_duration_seconds,
      p_units_of_lye: readingCols.units_of_lye,
  } as const;

  const withSetup =
    input.initialSetup != null && input.initialSetup.groups.length > 0;
  if (
    (withSetup && !isCanonicalRetryKey(input.initialSetup!.idempotencyKey)) ||
    (!withSetup && typeof input.createKey === "string" && input.createKey.length >= 8 && !isCanonicalRetryKey(input.createKey))
  ) {
    return { ok: false, error: NON_CANONICAL_KEY_MESSAGE };
  }
  const bareKey =
    !withSetup && typeof input.createKey === "string" && input.createKey.length >= 8
      ? input.createKey
      : null;

  const setupGroups: SetupSubmissionGroup[] = [];
  let resolvedSetupMachineId: string | null = withSetup ? input.initialSetup!.machineId : null;
  let resolvedIdentityMachineId: string | null = input.machineIdentity?.machineId ?? null;
  if (isUnspecifiedDeviceId(resolvedSetupMachineId) || isUnspecifiedDeviceId(resolvedIdentityMachineId)) {
    const ensured = await ensureUnspecifiedMachine(supabase as unknown as MachineDb, studio.id);
    if (!ensured.ok) return { ok: false, error: ensured.error, unresolved: false };
    if (isUnspecifiedDeviceId(resolvedSetupMachineId)) resolvedSetupMachineId = ensured.value;
    if (isUnspecifiedDeviceId(resolvedIdentityMachineId)) resolvedIdentityMachineId = ensured.value;
  }
  const placeholderRead =
    resolvedSetupMachineId !== null || resolvedIdentityMachineId !== null
      ? await listUnspecifiedMachines(supabase as unknown as MachineDb, studio.id)
      : null;
  const placeholderIds = new Set(placeholderRead?.ok ? placeholderRead.value.map((d) => d.deviceId) : []);
  if (withSetup) {
    const setup = input.initialSetup!;
    const db = supabase as unknown as MachineDb;
    const inventory = await listStudioDevices(db, studio.id);
    const device = [...inventory.devices, ...(placeholderRead?.ok ? placeholderRead.value : [])].find((d) => d.deviceId === resolvedSetupMachineId);
    if (!device) {
      return {
        ok: false,
        error: "That machine is not registered to this studio.",
      };
    }
    const rolloutOk = await guardXcellRollout(db, {
      studioId: studio.id,
      unitProfileId: device.isUnspecified === true ? null : device.profileId,
      deviceId: resolvedSetupMachineId,
      receipt: createReceiptLookup(db, input.sessionId, setup.idempotencyKey),
    });
    if (!rolloutOk.ok) return { ok: false, error: rolloutOk.error, unresolved: rolloutOk.reason === "receipt" };
    const profile = currentProfile(catalogueForRuntime(), device.profileId);
    if (!profile) {
      return { ok: false, error: "That machine does not offer that mode." };
    }
    for (const g of setup.groups) {
      const checked = validateSubmittedReadings(
        device,
        profile,
        setup.modeKey,
        g.readings,
        g.channels,
      );
      if ("error" in checked) return { ok: false, error: checked.error };
      setupGroups.push({
        groupKey: g.groupKey,
        newGroupRef: g.newGroupRef,
        channels: g.channels,
        readings: checked.rows,
      });
    }
  }

  const identity = input.machineIdentity ?? null;
  const identityOnly =
    !withSetup &&
    identity !== null &&
    (identity.machineId !== null || identity.profileId !== null);
  if (identityOnly) {
    const allowed = await checkIdentityChoice(supabase as unknown as MachineDb, { studioId: studio.id, practitionerId: practitioner.id }, {
      deviceId: resolvedIdentityMachineId,
      modeKey: identity.modeKey,
      profileId: identity.profileId,
    }, { allowUnspecified: true });
    if (!allowed.ok && allowed.reason === "unreadable") return { ok: false, error: allowed.error, unresolved: true };
    if (!allowed.ok && allowed.reason !== "availability") return { ok: false, error: allowed.error, unresolved: false };
    if (allowed.ok) {
      const rolloutOk = await guardXcellRollout(supabase as unknown as MachineDb, {
        studioId: studio.id,
        unitProfileId: (resolvedIdentityMachineId !== null && placeholderIds.has(resolvedIdentityMachineId)) ? null : allowed.unitProfileId,
        deviceId: resolvedIdentityMachineId,
        receipt: createReceiptLookup(supabase as unknown as MachineDb, input.sessionId, bareKey),
      });
      if (!rolloutOk.ok) return { ok: false, error: rolloutOk.error, unresolved: rolloutOk.reason === "receipt" };
    }
  }
  const identityArgs = {
        ...blockArgs,
        p_machine_profile_id: withSetup ? null : (identity?.profileId ?? null),
        p_studio_machine_id: withSetup
          ? resolvedSetupMachineId
          : resolvedIdentityMachineId,
        p_setup_mode_key: withSetup
          ? input.initialSetup!.modeKey
          : (identity?.modeKey ?? null),
        p_setup_idempotency_key: withSetup
          ? input.initialSetup!.idempotencyKey
          : bareKey,
        p_setup_groups: setupGroups.map((g) => ({
          ...(g.groupKey === null
            ? { new_group_ref: g.newGroupRef }
            : { group_key: g.groupKey }),
          channels: g.channels,
          readings: g.readings.map((r) => ({
            stage_key: r.stageKey,
            field_key: r.fieldKey,
            ...(r.value.kind === "value"
              ? { value: String(r.value.value) }
              : r.value.kind === "text" ? { value_text: r.value.value } : { absence_reason: r.value.reason }),
            native_unit: r.nativeUnit,
            decimals: r.decimals,
            observation_source: r.observationSource,
          })),
        })),
      };
  let createdRows: unknown;
  let cmdErr: { code?: string | null; message?: string } | null;
  if (withSetup || identityOnly || bareKey) {
    ({ data: createdRows, error: cmdErr } = await supabase.rpc(
      "create_block_with_initial_setup_and_identity",
      identityArgs,
    ));
    if (isMissingCommand(cmdErr)) {
      if (identityOnly) {
        return { ok: false, error: MACHINE_CHOICE_NOT_STORABLE_YET };
      }
      const { p_machine_profile_id: _omit, ...legacyArgs } = identityArgs;
      void _omit;
      ({ data: createdRows, error: cmdErr } = await supabase.rpc(
        "create_block_with_initial_setup",
        legacyArgs,
      ));
    }
  } else {
    ({ data: createdRows, error: cmdErr } = await supabase.rpc("create_block_with_entry", blockArgs));
  }
  if (cmdErr) {
    if ((withSetup || bareKey) && !isDefinitiveDatabaseAnswer(cmdErr)) {
      return {
        ok: false as const,
        error: INITIAL_SAVE_UNRESOLVED,
        unresolved: true as const,
      };
    }
    return { ok: false, error: mapBlockCommandError(cmdErr) };
  }

  const asRow = Array.isArray(createdRows)
    ? (createdRows[0] as { block_id?: string } | undefined)
    : (createdRows as { block_id?: string; setup?: unknown } | null);
  const unresolvableResponse = (): BlockResult =>
    withSetup || bareKey
      ? {
          ok: false as const,
          error: INITIAL_SAVE_UNRESOLVED,
          unresolved: true as const,
        }
      : { ok: false, error: GENERIC_BLOCK_COMMAND_ERROR };

  const createdBlockId = asRow?.block_id;
  const setupResult = Array.isArray(createdRows)
    ? undefined
    : (createdRows as { setup?: unknown } | null)?.setup;
  if (!createdBlockId) {
    return unresolvableResponse();
  }

  const { data: blockRow, error: blockReadErr } = await supabase
    .from("session_blocks")
    .select("*")
    .eq("id", createdBlockId)
    .single();
  if (blockReadErr || !blockRow) {
    return unresolvableResponse();
  }

  if (withSetup && !hasSetupReceipt(setupResult)) {
    return unresolvableResponse();
  }
  const block = blockRow as SessionBlock;

  await rememberMachineFrequencyDefault(
    studio.id,
    (input.machineFrequency ?? null) as MachineFrequency | null,
  );
  revalidatePath(`/clients/${input.clientId}/sessions/${input.sessionId}`);
  revalidatePath(`/clients/${input.clientId}`);
  return { ok: true, block: block as SessionBlock, setup: setupResult };
}

export type UpdateAreaWithEntryInput = {
  clientId: string;
  sessionId: string;
  blockId: string;
  firstEntryId?: string | null;
  expectedUpdatedAt?: string | null;
  mode?: SessionMode | null;
  apilusModality?: ApilusModality | null;
  energyLevel?: number | null;
  minutesPerformed?: number | null;
  probeOptionKey?: string | null;
  probeLotNumber?: string | null;
  probeInventoryItemId?: string | null;
  machineFrequency?: MachineFrequency | null;
  primaryArea?: string | null;
  side?: string | null;
  customAreaDetail?: string | null;
  areaIsCustom?: boolean;
  areas?: AreaSetInput;
  readings?: EntryReadingsInput;
  toleranceRating?: number | null;
  reactionType?: string | null;
  reactionNotes?: string | null;
  cautionForNextSession?: boolean;
  cautionNote?: string | null;
  numbingStatus?: string | null;
  numbingNotes?: string | null;
  probeLotConfirmed?: boolean;
};

export async function updateTreatmentAreaWithEntryAction(
  input: UpdateAreaWithEntryInput,
): Promise<BlockResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return { ok: false, error: "Inactive practitioners cannot edit sessions." };
  }
  await assertSessionForClient(studio.id, input.clientId, input.sessionId);

  const areaCheck = normalizeStructuredArea({
    primaryArea: input.primaryArea ?? null,
    side: input.side ?? null,
    customAreaDetail: input.customAreaDetail ?? null,
    areaIsCustom: input.areaIsCustom ?? false,
  });
  if (!areaCheck.ok) return areaCheck;

  const probeCheck = resolveStructuredProbe(input.probeOptionKey);
  if (!probeCheck.ok) return probeCheck;

  const responseCheck = normalizeClinicalResponse(input);
  if (!responseCheck.ok) return responseCheck;

  const areaSetCheck = input.areas !== undefined ? normalizeAreaSet(input.areas) : null;
  if (areaSetCheck && !areaSetCheck.ok) return areaSetCheck;
  const areaRows = areaSetCheck ? areaSetCheck.value : null;
  const proj = areaRows && areaRows.length > 0 ? deriveLegacyProjection(areaRows) : null;
  const blockPrimaryArea = proj
    ? proj.primaryArea
    : areaRows
      ? null
      : areaCheck.value.primary_area;
  const blockSide = proj ? proj.side : areaRows ? null : areaCheck.value.side;
  const blockCustomDetail = areaRows ? null : areaCheck.value.custom_area_detail;

  const readings = input.readings ?? {};
  const area = blockPrimaryArea;

  const readingsCheck = validateReadings(readings);
  if (!readingsCheck.ok) return readingsCheck;
  const setupCheck = validateSetupNumbers(input, readings);
  if (!setupCheck.ok) return setupCheck;

  if (!input.firstEntryId && !area && readingsPresent(readings)) {
    return {
      ok: false,
      error: "Choose a treatment area before saving treatment details.",
    };
  }

  const supabase = await createClient();

  const { data: storedBlock, error: storedErr } = await supabase
    .from("session_blocks")
    .select("probe_key, probe_inventory_item_id, probe_lot_number")
    .eq("id", input.blockId)
    .eq("studio_id", studio.id)
    .eq("session_id", input.sessionId)
    .is("deleted_at", null)
    .maybeSingle();
  if (storedErr) {
    return { ok: false, error: "Could not load the settings block to save." };
  }

  const inv = await resolveProbeInventorySelection(supabase, studio.id, {
    probeInventoryItemId: input.probeInventoryItemId ?? null,
    probeKey: probeCheck.columns.probe_key,
    manualLotNumber: input.probeLotNumber ?? null,
    probeLotConfirmed: Boolean(input.probeLotConfirmed),
    existingProbeKey: (storedBlock?.probe_key as string | null) ?? null,
    existingInventoryItemId:
      (storedBlock?.probe_inventory_item_id as string | null) ?? null,
    existingSnapshot: (storedBlock?.probe_lot_number as string | null) ?? null,
  });
  if (!inv.ok) return inv;

  const blockFields = {
    mode: input.mode ?? null,
    apilus_modality: input.apilusModality ?? null,
    energy_level: input.energyLevel ?? null,
    minutes_performed: input.minutesPerformed ?? null,
    machine_frequency: input.machineFrequency ?? null,
    probe_lot_number: inv.probeLotNumber,
    probe_inventory_item_id: inv.probeInventoryItemId,
    probe_lot_confirmed:
      Boolean(input.probeLotConfirmed) && (inv.probeLotNumber ?? "").trim() !== "",
    primary_area: blockPrimaryArea,
    side: blockSide,
    custom_area_detail: blockCustomDetail,
    ...probeCheck.columns,
    ...responseCheck.columns,
  };

  const snap = entryMachineSnapshot({
    mode: (input.mode ?? null) as SessionMode | null,
    apilusModality: (input.apilusModality ?? null) as ApilusModality | null,
    energyLevel: input.energyLevel ?? null,
    minutesPerformed: input.minutesPerformed ?? null,
    machineFrequency: (input.machineFrequency ?? null) as MachineFrequency | null,
  });
  const readingCols = structuredReadingColumns(
    (input.mode ?? null) as SessionMode | null,
    readings,
  );
  const updatingEntry = Boolean(input.firstEntryId);
  const creatingEntry = !updatingEntry && Boolean(area) && readingsPresent(readings);
  const { error: cmdErr } = await supabase.rpc("update_block_with_entry", {
    p_session_id: input.sessionId,
    p_client_id: input.clientId,
    p_block_id: input.blockId,
    p_block: blockFields,
    p_block_extra: { probe_inventory_item_id: inv.probeInventoryItemId },
    p_areas: areaRows
      ? areaRows.map((a, i) => ({
          area: a.area,
          laterality: a.laterality,
          display_order: i,
        }))
      : null,
    p_expected_updated_at: input.expectedUpdatedAt ?? null,
    p_with_entry: updatingEntry || creatingEntry,
    p_entry_id: input.firstEntryId ?? null,
    p_area: area ?? null,
    p_areas_list: updatingEntry
      ? area
        ? [area]
        : null
      : areaRows && areaRows.length > 0
        ? areaRows.map((sa) => sa.area)
        : area
          ? [area]
          : null,
    p_probe_size: null,
    p_probe_lot_id: null,
    p_pulse_count: clampPulseCount(readings.pulseCount),
    p_pulse_delay_seconds: resolvePulseDelaySeconds(readings),
    p_comments: normalizedComments(readings),
    p_observation_chips: normalizedChips(readings),
    p_mode: snap.mode,
    p_apilus_modality: snap.apilus_modality,
    p_energy_level: snap.energy_level,
    p_minutes_performed: snap.minutes_performed,
    p_machine_frequency: snap.machine_frequency,
    p_probe_type: null,
    p_hairs_treated: readings.hairsTreated ?? null,
    p_galvanic_ma: readingCols.galvanic_ma,
    p_galvanic_duration_seconds: readingCols.galvanic_duration_seconds,
    p_thermolysis_intensity_percent: readingCols.thermolysis_intensity_percent,
    p_thermolysis_duration_seconds: readingCols.thermolysis_duration_seconds,
    p_units_of_lye: readingCols.units_of_lye,
  });
  if (cmdErr) {
    if (isStaleBlockVersion(cmdErr)) {
      return {
        ok: false,
        error:
          "This settings block was changed elsewhere. Reload the session and re-apply your edit.",
      };
    }
    return { ok: false, error: mapBlockCommandError(cmdErr) };
  }

  const { data: blockRow, error: blockReadErr } = await supabase
    .from("session_blocks")
    .select("*")
    .eq("id", input.blockId)
    .single();
  if (blockReadErr || !blockRow) {
    return { ok: false, error: GENERIC_BLOCK_COMMAND_ERROR };
  }
  const block = blockRow as SessionBlock;

  await rememberMachineFrequencyDefault(
    studio.id,
    (input.machineFrequency ?? null) as MachineFrequency | null,
  );
  revalidatePath(`/clients/${input.clientId}/sessions/${input.sessionId}`);
  revalidatePath(`/clients/${input.clientId}`);
  return { ok: true, block: block as SessionBlock };
}
