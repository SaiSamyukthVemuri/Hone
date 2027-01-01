"use server";

import { CHART_CARD_CHECK_UNAVAILABLE_ERROR, CHART_HOLDS_CARD_MONEY_ERROR, checkChartCardMoney } from "@/lib/billing/appointment-card-guard";
import { revalidatePath } from "next/cache";
import { safeLog } from "@/lib/logging/safe-log";
import { GENERIC_SESSION_COMMAND_ERROR, mapSessionCommandError } from "@/lib/sessions/session-command-errors";
import { CHANGED_ELSEWHERE_MESSAGE, CHANGED_ELSEWHERE_RELOAD_MESSAGE, isChangedElsewhere } from "@/lib/sessions/changed-elsewhere";
import { mapBlockCommandError } from "@/lib/sessions/block-command-errors";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { typedStudioInstant } from "@/lib/booking/typed-time";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { validateProbeLotId } from "@/lib/sessions/probe-lot-validation";
import { normalizeChips, verifyStoredChips } from "@/lib/observation-chips";
import type { ElectrolysisMode } from "@/lib/types/database";
import {
  PULSE_COUNT_DEFAULT,
  PULSE_COUNT_MAX,
  PULSE_COUNT_MIN,
  PULSE_DELAY_MIN,
  PULSE_DELAY_MAX,
  PULSE_DELAY_RANGE_ERROR,
} from "@/lib/constants";
import { dbErrorCode } from "@/lib/logging/error-class";
import { ACTION_OK, actionFailed, type ActionResult } from "@/lib/actions/action-result";
import { userFacingDbFailure } from "@/lib/logging/user-facing-db-failure";

const VALID_MODES: ReadonlyArray<ElectrolysisMode> = ["thermo", "galv", "blend"];

function resolvePulseDelay(
  value: FormDataEntryValue | null,
  pulseCount: number,
): number | null {
  if (pulseCount <= 1) return null;
  if (typeof value !== "string" || value.trim() === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < PULSE_DELAY_MIN || n > PULSE_DELAY_MAX) {
    throw new Error(PULSE_DELAY_RANGE_ERROR);
  }
  return Math.round(n * 100) / 100;
}

function clampedPulseCount(value: FormDataEntryValue | null): number {
  if (typeof value !== "string" || value.trim() === "") return PULSE_COUNT_DEFAULT;
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return PULSE_COUNT_DEFAULT;
  return Math.min(PULSE_COUNT_MAX, Math.max(PULSE_COUNT_MIN, n));
}

type BoundSpec = { field: string; label: string; min: number; max?: number; integer?: boolean };
function outOfRangeReading(formData: FormData, specs: ReadonlyArray<BoundSpec>): string | null {
  for (const { field, label, min, max, integer } of specs) {
    const raw = formData.get(field);
    if (typeof raw !== "string" || raw.trim() === "") continue;
    const n = Number(raw);
    const bad = !Number.isFinite(n) || n < min || (max !== undefined && n > max) || (integer === true && !Number.isInteger(n));
    if (bad) {
      const range = max !== undefined ? `between ${min} and ${max}` : `${min} or more`;
      return `${label} must be ${range}${integer ? " (a whole number)" : ""}. Nothing was saved.`;
    }
  }
  return null;
}

function nullableString(value: FormDataEntryValue | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function nullableNumber(value: FormDataEntryValue | null): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function nonNegNumber(value: FormDataEntryValue | null): number | null {
  const n = nullableNumber(value);
  return n != null && n >= 0 ? n : null;
}

function parseAreasJson(value: FormDataEntryValue | null): string[] {
  if (typeof value !== "string" || value.trim() === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of parsed) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

const VISIT_DELETED_ERROR =
  "This visit was deleted, so this was not saved. Copy any text you want to keep before you leave this page.";

async function assertSessionVisible(
  studioId: string,
  clientId: string,
  sessionId: string,
): Promise<{ deleted: boolean }> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("sessions")
    .select("id, deleted_at")
    .eq("id", sessionId)
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .maybeSingle();
  if (error) throw new Error(`Failed to load session: ${dbErrorCode(error)}`);
  if (!data) throw new Error("Session not found.");
  return { deleted: data.deleted_at != null };
}

type EnsureBlockParams = {
  sessionId: string;
  mode: ElectrolysisMode | null;
  apilusModality: string | null;
  energyLevel: number | null;
  minutesPerformed: number | null;
  probeType: string | null;
  probeSize: string | null;
  machineFrequency: string | null;
};

function defaultBlockValues(params: EnsureBlockParams): Record<string, unknown> {
  return {
    block_name: "Main",
    mode: params.mode,
    apilus_modality: params.apilusModality,
    energy_level: params.energyLevel,
    minutes_performed: params.minutesPerformed,
    probe_type: params.probeType,
    probe_size: params.probeSize,
    machine_frequency: params.machineFrequency,
  };
}

export type AddElectrolysisEntryResult =
  | { ok: true; entryId: string; observationChips: string[] }
  | { ok: false; code: "invalid_input"; error: string }
  | { ok: false; code: "not_persisted"; error: string }
  | { ok: false; code: "unverified"; entryId: string; error: string };

const CHIPS_UNREADABLE_ERROR =
  "Your observations couldn't be read, so nothing was saved. Please re-select them and try again.";
const CHIPS_UNVERIFIED_ERROR =
  "This pass may have been saved, but we couldn't confirm your observations recorded correctly. Don't re-add it: reload the session to check first.";

function parseSubmittedChips(
  raw: FormDataEntryValue | null,
): { ok: true; chips: string[] } | { ok: false } {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { ok: true, chips: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false };
  }
  if (!Array.isArray(parsed)) return { ok: false };
  return { ok: true, chips: normalizeChips(parsed) };
}

export async function addElectrolysisEntryAction(
  formData: FormData,
): Promise<AddElectrolysisEntryResult> {
  const sessionId = formData.get("session_id");
  const clientId = formData.get("client_id");
  const areas = parseAreasJson(formData.get("areas"));

  if (typeof sessionId !== "string" || !sessionId) throw new Error("Missing session.");
  if (typeof clientId !== "string" || !clientId) throw new Error("Missing client.");
  if (areas.length === 0) throw new Error("Area is required.");
  const area = areas[0];

  const chipParse = parseSubmittedChips(formData.get("observation_chips"));
  if (!chipParse.ok) {
    return { ok: false, code: "invalid_input", error: CHIPS_UNREADABLE_ERROR };
  }
  const observationChips = chipParse.chips;

  const modeRaw = formData.get("mode");
  const mode =
    typeof modeRaw === "string" && VALID_MODES.includes(modeRaw as ElectrolysisMode)
      ? (modeRaw as ElectrolysisMode)
      : null;

  const { studio } = await getCurrentPractitionerWithStudio();
  if ((await assertSessionVisible(studio.id, clientId, sessionId)).deleted) return { ok: false, code: "not_persisted", error: VISIT_DELETED_ERROR };

  const apilusModalityRaw = pickEnum(
    formData.get("apilus_modality"),
    APILUS_MODALITY_VALUES,
  );
  const apilusModality = mode === "galv" ? null : apilusModalityRaw;
  const energyLevelRaw = pickInteger(formData.get("energy_level"), {
    min: 0,
  });
  const keepsEnergyLevel = mode !== "galv";
  const energyLevel = keepsEnergyLevel ? energyLevelRaw : null;
  const minutesPerformed = pickInteger(formData.get("minutes_performed"), {
    min: 0,
  });
  const probeType = pickEnum(formData.get("probe_type"), PROBE_TYPE_VALUES);
  const machineFrequency = pickEnum(
    formData.get("machine_frequency"),
    MACHINE_FREQUENCY_VALUES,
  );
  const hairsTreated = pickInteger(formData.get("hairs_treated"), { min: 0 });
  const probeSize = nullableString(formData.get("probe_size"));

  const wantGalv = mode === "galv" || mode === "blend";
  const wantThermo = mode === "thermo" || mode === "blend";
  const rangeRefusal = outOfRangeReading(formData, [
    ...(!keepsEnergyLevel ? [] : [{ field: "energy_level", label: "Energy level", min: 0, integer: true }]),
    { field: "minutes_performed", label: "Minutes performed", min: 0, max: 1440, integer: true },
    { field: "hairs_treated", label: "Hairs treated", min: 0, integer: true },
    ...(wantGalv
      ? [
          { field: "galvanic_ma", label: "Galvanic mA", min: 0 },
          { field: "galvanic_duration_seconds", label: "Galvanic duration", min: 0, integer: true },
          { field: "units_of_lye", label: "Units of lye", min: 0 },
        ]
      : []),
    ...(wantThermo
      ? [
          { field: "thermolysis_intensity_percent", label: "Thermolysis intensity", min: 0, max: 100, integer: true },
          { field: "thermolysis_duration_seconds", label: "Thermolysis duration", min: 0 },
          { field: "pulse_count", label: "Pulse count", min: PULSE_COUNT_MIN, max: PULSE_COUNT_MAX, integer: true },
        ]
      : []),
  ]);
  if (rangeRefusal) return { ok: false, code: "invalid_input", error: rangeRefusal };
  const galvanicMa = wantGalv ? nonNegNumber(formData.get("galvanic_ma")) : null;
  const galvanicDurationSeconds = wantGalv
    ? pickInteger(formData.get("galvanic_duration_seconds"), { min: 0 })
    : null;
  const thermolysisIntensityPercent = wantThermo
    ? pickInteger(formData.get("thermolysis_intensity_percent"), {
        min: 0,
        max: 100,
      })
    : null;
  const thermolysisDurationSeconds = wantThermo
    ? nonNegNumber(formData.get("thermolysis_duration_seconds"))
    : null;
  const unitsOfLye = wantGalv ? nonNegNumber(formData.get("units_of_lye")) : null;

  const explicitBlockId = nullableString(formData.get("block_id"));
  const blockDefaults = defaultBlockValues({
    sessionId,
    mode,
    apilusModality,
    energyLevel,
    minutesPerformed,
    probeType,
    probeSize,
    machineFrequency,
  });

  const pulseCount = clampedPulseCount(formData.get("pulse_count"));
  const pulseDelaySeconds = resolvePulseDelay(
    formData.get("pulse_delay_seconds"),
    pulseCount,
  );

  const supabase = await createClient();
  const lotCheck = await validateProbeLotId(
    supabase,
    studio.id,
    nullableString(formData.get("probe_lot_id")),
  );
  if (!lotCheck.ok) throw new Error(lotCheck.error);
  const { data: passRows, error } = await supabase.rpc("add_electrolysis_pass", {
    p_session_id: sessionId,
    p_client_id: clientId,
    p_block_id: explicitBlockId,
    p_block_defaults: blockDefaults,
    p_area: area,
    p_areas_list: areas,
    p_probe_size: probeSize,
    p_probe_lot_id: lotCheck.value,
    p_mode: mode,
    p_intensity: nullableNumber(formData.get("intensity")),
    p_duration_seconds: nullableNumber(formData.get("duration_seconds")),
    p_pulse_count: pulseCount,
    p_pulse_delay_seconds: pulseDelaySeconds,
    p_comments: nullableString(formData.get("comments")),
    p_observation_chips: observationChips,
    p_apilus_modality: apilusModality,
    p_energy_level: energyLevel,
    p_minutes_performed: minutesPerformed,
    p_probe_type: probeType,
    p_machine_frequency: machineFrequency,
    p_hairs_treated: hairsTreated,
    p_galvanic_ma: galvanicMa,
    p_galvanic_duration_seconds: galvanicDurationSeconds,
    p_thermolysis_intensity_percent: thermolysisIntensityPercent,
    p_thermolysis_duration_seconds: thermolysisDurationSeconds,
    p_units_of_lye: unitsOfLye,
  });

  const inserted = Array.isArray(passRows)
    ? (passRows[0] as { entry_id?: string } | undefined)
    : (passRows as { entry_id?: string } | null);
  if (error || !inserted?.entry_id) {
    return {
      ok: false,
      code: "not_persisted",
      error: error
        ? `Failed to add entry: ${mapBlockCommandError(error)}`
        : "Failed to add entry: the entry did not persist",
    };
  }
  const entryId = inserted.entry_id;

  const { data: verifyRow, error: verifyErr } = await supabase
    .from("electrolysis_entries")
    .select("observation_chips")
    .eq("id", entryId)
    .eq("session_id", sessionId)
    .maybeSingle();

  if (verifyErr || !verifyRow) {
    return { ok: false, code: "unverified", entryId, error: CHIPS_UNVERIFIED_ERROR };
  }
  const verdict = verifyStoredChips(
    (verifyRow as { observation_chips: unknown }).observation_chips,
    observationChips,
  );
  if (!verdict.ok) {
    return { ok: false, code: "unverified", entryId, error: CHIPS_UNVERIFIED_ERROR };
  }

  revalidatePath(`/clients/${clientId}/sessions/${sessionId}`);
  revalidatePath(`/clients/${clientId}`);
  return { ok: true, entryId, observationChips };
}

export async function addLaserEntryAction(formData: FormData): Promise<ActionResult> {
  const sessionId = formData.get("session_id");
  const clientId = formData.get("client_id");
  const zone = nullableString(formData.get("zone"));

  if (typeof sessionId !== "string" || !sessionId) return actionFailed("That session could not be found. Reload the page and try again.");
  if (typeof clientId !== "string" || !clientId) return actionFailed("That client could not be found. Reload the page and try again.");
  if (!zone) return actionFailed("Enter the treatment zone, then add the entry again.");

  const { studio } = await getCurrentPractitionerWithStudio();
  if ((await assertSessionVisible(studio.id, clientId, sessionId)).deleted) return actionFailed(VISIT_DELETED_ERROR);

  const equipmentParams: Record<string, string> = {};
  const fluence = nullableString(formData.get("fluence"));
  const pulseWidth = nullableString(formData.get("pulse_width"));
  const spotSize = nullableString(formData.get("spot_size"));
  if (fluence) equipmentParams.fluence = fluence;
  if (pulseWidth) equipmentParams.pulse_width = pulseWidth;
  if (spotSize) equipmentParams.spot_size = spotSize;

  const sessionNumberRaw = formData.get("session_number");
  const sessionNumber =
    typeof sessionNumberRaw === "string" && sessionNumberRaw.trim() !== ""
      ? parseInt(sessionNumberRaw, 10)
      : null;

  const supabase = await createClient();
  const { error } = await supabase.rpc("create_laser_entry", {
    p_session_id: sessionId,
    p_client_id: clientId,
    p_zone: zone,
    p_session_number: Number.isFinite(sessionNumber) ? sessionNumber : null,
    p_equipment_params:
      Object.keys(equipmentParams).length > 0 ? equipmentParams : null,
    p_observation_notes: nullableString(formData.get("observation_notes")),
  });

  if (error) return actionFailed(userFacingDbFailure("add the entry", error, "add_laser_entry_failed"));
  revalidatePath(`/clients/${clientId}/sessions/${sessionId}`);
  revalidatePath(`/clients/${clientId}`);
  return ACTION_OK;
}

async function softDeleteEntry(
  table: "electrolysis_entries" | "laser_entries",
  formData: FormData,
): Promise<ActionResult> {
  const id = formData.get("id");
  const sessionId = formData.get("session_id");
  const clientId = formData.get("client_id");
  const rawReason = formData.get("reason");
  if (typeof id !== "string" || !id) throw new Error("Missing entry id.");
  if (typeof sessionId !== "string" || !sessionId) throw new Error("Missing session.");
  if (typeof clientId !== "string" || !clientId) throw new Error("Missing client.");
  const reason =
    typeof rawReason === "string" && rawReason.trim().length > 0
      ? rawReason.trim()
      : null;

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    throw new Error("Inactive practitioners cannot remove passes.");
  }
  if ((await assertSessionVisible(studio.id, clientId, sessionId)).deleted) return actionFailed(VISIT_DELETED_ERROR);

  const admin = createAdminClient();
  const { data, error } = await admin
    .from(table)
    .update({
      deleted_at: new Date().toISOString(),
      deleted_by: practitioner.id,
      delete_reason: reason,
    })
    .eq("id", id)
    .eq("session_id", sessionId)
    .is("deleted_at", null)
    .select("id");
  if (error) {
    safeLog.error(
      JSON.stringify({
        event: "remove_pass_update_failed",
        table,
        code: dbErrorCode(error),
        studioId: studio.id,
        sessionId,
        entryId: id,
        timestamp: new Date().toISOString(),
      }),
    );
    throw new Error("Could not remove this pass. Please try again.");
  }
  if (!data || data.length !== 1) {
    if (data && data.length > 1) {
      safeLog.error(
        JSON.stringify({
          event: "remove_pass_multi_row",
          table,
          matched: data.length,
          studioId: studio.id,
          sessionId,
          entryId: id,
          timestamp: new Date().toISOString(),
        }),
      );
      throw new Error("Could not remove this pass. Please try again.");
    }
    throw new Error("This pass has already been removed.");
  }
  revalidatePath(`/clients/${clientId}/sessions/${sessionId}`);
  revalidatePath(`/clients/${clientId}`);
  return ACTION_OK;
}

export async function deleteElectrolysisEntryAction(
  formData: FormData,
): Promise<ActionResult> {
  return softDeleteEntry("electrolysis_entries", formData);
}

export async function deleteLaserEntryAction(formData: FormData): Promise<ActionResult> {
  return softDeleteEntry("laser_entries", formData);
}

export async function updateSessionPriceAction(formData: FormData): Promise<void> {
  const sessionId = formData.get("session_id");
  const clientId = formData.get("client_id");
  if (typeof sessionId !== "string" || !sessionId) throw new Error("Missing session.");
  if (typeof clientId !== "string" || !clientId) throw new Error("Missing client.");

  const rawDollars = formData.get("price_dollars");
  let priceCents: number | null;
  if (typeof rawDollars !== "string" || rawDollars.trim() === "") {
    priceCents = null;
  } else {
    const n = Number(rawDollars);
    if (!Number.isFinite(n) || n < 0)
      throw new Error("Price must be a non-negative number.");
    priceCents = Math.round(n * 100);
  }

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") throw new Error("Only the studio owner can change prices.");
  if ((await assertSessionVisible(studio.id, clientId, sessionId)).deleted) throw new Error(VISIT_DELETED_ERROR);

  const supabase = await createClient();
  const { error } = await supabase.rpc("set_session_price", {
    p_session_id: sessionId,
    p_client_id: clientId,
    p_price_cents: priceCents,
  });
  if (error) throw new Error(`Failed to update price: ${mapSessionCommandError(error)}`);
  revalidatePath(`/clients/${clientId}/sessions/${sessionId}`);
  revalidatePath(`/clients/${clientId}`);
}

export type NextSessionNoteResult =
  | { ok: true; cleared: boolean }
  | { ok: false; error: string; code?: undefined }
  | { ok: false; error: string; code: "stale"; latest: string };

export async function updateNextSessionNoteAction(
  formData: FormData,
): Promise<NextSessionNoteResult> {
  const sessionId = formData.get("session_id");
  const clientId = formData.get("client_id");
  if (typeof sessionId !== "string" || !sessionId) {
    return { ok: false, error: "Missing session." };
  }
  if (typeof clientId !== "string" || !clientId) {
    return { ok: false, error: "Missing client." };
  }

  const note = nullableString(formData.get("next_session_note"));
  const expectedNote = nullableString(formData.get("expected_next_session_note"));

  const { studio } = await getCurrentPractitionerWithStudio();
  if ((await assertSessionVisible(studio.id, clientId, sessionId)).deleted) return { ok: false, error: VISIT_DELETED_ERROR };

  const supabase = await createClient();
  const { error } = await supabase.rpc("set_next_session_note", {
    p_session_id: sessionId,
    p_client_id: clientId,
    p_note: note,
    p_expected_note: expectedNote,
  });
  if (isChangedElsewhere(error)) {
    const { data, error: latestError } = await supabase
      .from("sessions")
      .select("next_session_note")
      .eq("id", sessionId)
      .maybeSingle();
    if (latestError || !data) return { ok: false, error: CHANGED_ELSEWHERE_RELOAD_MESSAGE };
    return { ok: false, code: "stale", error: CHANGED_ELSEWHERE_MESSAGE, latest: (data.next_session_note as string | null) ?? "" };
  }
  if (error) {
    return { ok: false, error: "Could not save the note. Try again." };
  }
  revalidatePath(`/clients/${clientId}/sessions/${sessionId}`);
  revalidatePath(`/clients/${clientId}`);
  return { ok: true, cleared: note === null };
}

export async function updateSessionPerformerAction(
  formData: FormData,
): Promise<ActionResult> {
  const sessionId = formData.get("session_id");
  const clientId = formData.get("client_id");
  const performerId = formData.get("performer_id");
  const expectedRaw = formData.get("expected_performer_id");
  if (typeof sessionId !== "string" || !sessionId) return actionFailed("That session could not be found. Reload the page and try again.");
  if (typeof clientId !== "string" || !clientId) return actionFailed("That client could not be found. Reload the page and try again.");

  const { studio } = await getCurrentPractitionerWithStudio();
  if ((await assertSessionVisible(studio.id, clientId, sessionId)).deleted) return actionFailed(VISIT_DELETED_ERROR);

  const newPerformerId = typeof performerId === "string" && performerId
    ? performerId
    : null;

  const supabase = await createClient();
  const { error } = await supabase.rpc("set_session_performer", {
    p_session_id: sessionId,
    p_client_id: clientId,
    p_performer_id: newPerformerId,
    p_expected_performer_id: typeof expectedRaw === "string" && expectedRaw ? expectedRaw : null,
  });
  if (isChangedElsewhere(error)) return actionFailed(CHANGED_ELSEWHERE_RELOAD_MESSAGE);
  if (error) return actionFailed(mapSessionCommandError(error));
  revalidatePath(`/clients/${clientId}/sessions/${sessionId}`);
  revalidatePath(`/clients/${clientId}`);
  return ACTION_OK;
}

export type EditStartedAtResult =
  | { ok: true }
  | { ok: false; error: string };

const APILUS_MODALITY_VALUES = [
  "Multiplex",
  "Microflash",
  "Picoflash",
  "Synchro",
  "Thermoflash",
  "Meloflash",
  "Evolublend",
  "Omniblend",
  "Picoblend",
  "Synchroblend",
  "Multiblend",
] as const;
const PROBE_TYPE_VALUES = [
  "Stainless steel regular",
  "Stainless steel gold",
  "IBL",
  "ITH",
] as const;
const MACHINE_FREQUENCY_VALUES = ["13.56 MHz", "27.12 MHz"] as const;

function pickEnum<T extends string>(
  raw: FormDataEntryValue | null,
  allowed: ReadonlyArray<T>,
): T | null {
  if (typeof raw !== "string" || raw === "") return null;
  return (allowed as ReadonlyArray<string>).includes(raw) ? (raw as T) : null;
}

function pickInteger(
  raw: FormDataEntryValue | null,
  opts: { min?: number; max?: number } = {},
): number | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n)) return null;
  if (opts.min !== undefined && n < opts.min) return null;
  if (opts.max !== undefined && n > opts.max) return null;
  return n;
}

export async function editSessionStartedAtAction(
  formData: FormData,
): Promise<EditStartedAtResult> {
  const sessionId = formData.get("session_id");
  const clientId = formData.get("client_id");
  const newStartedAtRaw = formData.get("new_started_at");
  const typedRaw = formData.get("new_started_local");
  const typed = typeof typedRaw === "string" && typedRaw ? typedRaw : null;
  const expectedStartedAtRaw = formData.get("expected_started_at");

  if (typeof sessionId !== "string" || !sessionId) {
    return { ok: false, error: "Missing session id." };
  }
  if (typeof clientId !== "string" || !clientId) {
    return { ok: false, error: "Missing client id." };
  }
  if (!typed && (typeof newStartedAtRaw !== "string" || !newStartedAtRaw)) {
    return { ok: false, error: "Pick a date and time." };
  }

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  const newDate = typed
    ? typedStudioInstant(typed.slice(0, 10), typed.slice(11, 16), studio.timezone)
    : new Date(String(newStartedAtRaw));
  if (newDate === null || Number.isNaN(newDate.getTime())) {
    return { ok: false, error: "That isn't a valid date or time." };
  }
  if (newDate.getTime() > Date.now()) {
    return { ok: false, error: "Session time cannot be in the future." };
  }
  const newStartedAtIso = newDate.toISOString();

  if (!practitioner.active) {
    return { ok: false, error: "Inactive practitioners cannot edit sessions." };
  }
  try {
    if ((await assertSessionVisible(studio.id, clientId, sessionId)).deleted) return { ok: false, error: VISIT_DELETED_ERROR };
  } catch {
    return { ok: false, error: GENERIC_SESSION_COMMAND_ERROR };
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("edit_session_started_at", {
    p_session_id: sessionId,
    p_client_id: clientId,
    p_started_at: newStartedAtIso,
    p_expected_started_at: typeof expectedStartedAtRaw === "string" && expectedStartedAtRaw ? expectedStartedAtRaw : null,
  });
  if (isChangedElsewhere(error)) {
    return { ok: false, error: CHANGED_ELSEWHERE_RELOAD_MESSAGE };
  }
  if (error) {
    return { ok: false, error: mapSessionCommandError(error) };
  }

  revalidatePath(`/clients/${clientId}/sessions/${sessionId}`);
  revalidatePath(`/clients/${clientId}`);
  revalidatePath("/dashboard");

  return { ok: true };
}

export async function softDeleteSessionAction(formData: FormData): Promise<ActionResult> {
  const sessionId = formData.get("session_id");
  const clientId = formData.get("client_id");
  const reasonRaw = formData.get("delete_reason");

  if (typeof sessionId !== "string" || !sessionId) return actionFailed("That session could not be found. Reload the page and try again.");
  if (typeof clientId !== "string" || !clientId) return actionFailed("That client could not be found. Reload the page and try again.");

  const reason = typeof reasonRaw === "string" ? reasonRaw.trim() : "";
  if (reason.length < 10) {
    return actionFailed("Write a reason of at least 10 characters, then delete the session again.");
  }

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return actionFailed("Your account is not active, so you cannot delete sessions. Ask the studio owner.");
  }
  await assertSessionVisible(studio.id, clientId, sessionId);
  const cardMoney = await checkChartCardMoney({ studioId: studio.id, sessionId });
  if (cardMoney !== "clear") {
    return actionFailed(cardMoney === "unavailable" ? CHART_CARD_CHECK_UNAVAILABLE_ERROR : CHART_HOLDS_CARD_MONEY_ERROR);
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("soft_delete_session", {
    p_session_id: sessionId,
    p_client_id: clientId,
    p_reason: reason,
  });
  if (error) return actionFailed(mapSessionCommandError(error));

  revalidatePath(`/clients/${clientId}`);
  revalidatePath("/dashboard");
  redirect(`/clients/${clientId}`);
}
