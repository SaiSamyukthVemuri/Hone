"use server";

import { CHANGED_ELSEWHERE_RELOAD_MESSAGE, isChangedElsewhere } from "@/lib/sessions/changed-elsewhere";
import { matchesSubmission, submissionId, SUBMISSION_CONFLICT, SUBMISSION_REQUIRED } from "@/lib/actions/submission";
import { revalidatePath } from "next/cache";
import { mapSessionCommandError } from "@/lib/sessions/session-command-errors";
import { createClient } from "@/lib/supabase/server";
import { userFacingDbFailure } from "@/lib/logging/user-facing-db-failure";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import type {
  TreatmentPlanStageHowOftenUnit,
  TreatmentPlanStageLengthUnit,
} from "@/lib/types/database";
import { DEFAULT_PLAN_STAGES } from "@/lib/treatment-plans/stage-defaults";

const MAX_NAME = 100;
const MAX_VISITS = 200;
const STAGE_NAME_MAX = 80;
const VISIT_LENGTH_MIN = 5;
const VISIT_LENGTH_MAX = 240;
const STAGE_LENGTH_MIN = 1;
const STAGE_LENGTH_MAX = 240;
const GOAL_MINUTES_OVERRIDE_MAX = 60000;
const PRIMARY_AREA_MAX = 60;
const TREATMENT_AREAS_MAX = 12;
const TIMELINE_MONTHS_MIN = 1;
const TIMELINE_MONTHS_MAX = 60;
const DEFAULT_SUGGESTED_VISIT_COUNT = 12;
const HOW_OFTEN_VALUES: ReadonlyArray<TreatmentPlanStageHowOftenUnit> = [
  "weekly",
  "every_2_weeks",
  "monthly",
];
const STAGE_LENGTH_UNIT_VALUES: ReadonlyArray<TreatmentPlanStageLengthUnit> = [
  "weeks",
  "months",
];

function trimmed(value: FormDataEntryValue | null): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseVisits(value: FormDataEntryValue | null): number | null {
  const t = trimmed(value);
  if (!t) return null;
  const n = parseInt(t, 10);
  if (!Number.isFinite(n)) return null;
  if (n < 1 || n > MAX_VISITS) return null;
  return n;
}

function parseTreatmentAreasFromFormData(
  formData: FormData,
):
  | { ok: true; value: string[] | null }
  | { ok: false; error: string } {
  if (!formData.has("treatment_areas")) {
    return { ok: true, value: null };
  }
  const raw = formData
    .getAll("treatment_areas")
    .map((v) => (typeof v === "string" ? v.trim() : ""))
    .filter((v) => v.length > 0);

  for (const v of raw) {
    if (v.length > PRIMARY_AREA_MAX) {
      return {
        ok: false,
        error: `Each treatment area must be ${PRIMARY_AREA_MAX} characters or fewer.`,
      };
    }
  }

  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const v of raw) {
    if (seen.has(v)) continue;
    seen.add(v);
    deduped.push(v);
  }

  if (deduped.length > TREATMENT_AREAS_MAX) {
    return {
      ok: false,
      error: `A plan can cover at most ${TREATMENT_AREAS_MAX} areas.`,
    };
  }

  return { ok: true, value: deduped };
}

function parseTimelineMonths(
  value: FormDataEntryValue | null,
):
  | { ok: true; value: number | null }
  | { ok: false; error: string } {
  const t = trimmed(value);
  if (!t) return { ok: true, value: null };
  const n = parseInt(t, 10);
  if (!Number.isFinite(n) || n < TIMELINE_MONTHS_MIN || n > TIMELINE_MONTHS_MAX) {
    return {
      ok: false,
      error: `Timeline months must be between ${TIMELINE_MONTHS_MIN} and ${TIMELINE_MONTHS_MAX}.`,
    };
  }
  return { ok: true, value: n };
}

export type ActionResult = { ok: true } | { ok: false; error: string };

export async function createTreatmentPlanAction(
  formData: FormData,
): Promise<ActionResult> {
  const clientId = trimmed(formData.get("client_id"));
  const name = trimmed(formData.get("name"));

  if (!clientId) return { ok: false, error: "Missing client id." };
  if (!name) return { ok: false, error: "Plan name is required." };
  if (name.length > MAX_NAME) {
    return { ok: false, error: `Plan name must be ${MAX_NAME} characters or fewer.` };
  }

  const suggestedFromForm = parseVisits(formData.get("suggested_visit_count"));
  const suggested = suggestedFromForm ?? DEFAULT_SUGGESTED_VISIT_COUNT;

  const primaryAreaRaw = trimmed(formData.get("primary_area"));
  if (primaryAreaRaw.length > PRIMARY_AREA_MAX) {
    return {
      ok: false,
      error: `Primary area must be ${PRIMARY_AREA_MAX} characters or fewer.`,
    };
  }

  const areasParsed = parseTreatmentAreasFromFormData(formData);
  if (!areasParsed.ok) return { ok: false, error: areasParsed.error };

  let treatmentAreas: string[] | null;
  let primaryArea: string | null;
  if (areasParsed.value !== null) {
    treatmentAreas = areasParsed.value.length === 0 ? null : areasParsed.value;
    primaryArea =
      treatmentAreas != null && treatmentAreas.length > 0
        ? treatmentAreas[0]
        : primaryAreaRaw.length === 0
          ? null
          : primaryAreaRaw;
  } else {
    treatmentAreas = null;
    primaryArea = primaryAreaRaw.length === 0 ? null : primaryAreaRaw;
  }

  const tlMinParsed = parseTimelineMonths(
    formData.get("estimated_timeline_months_min"),
  );
  if (!tlMinParsed.ok) return { ok: false, error: tlMinParsed.error };
  const tlMaxParsed = parseTimelineMonths(
    formData.get("estimated_timeline_months_max"),
  );
  if (!tlMaxParsed.ok) return { ok: false, error: tlMaxParsed.error };
  if (
    tlMinParsed.value != null &&
    tlMaxParsed.value != null &&
    tlMinParsed.value > tlMaxParsed.value
  ) {
    return {
      ok: false,
      error: "Timeline from-months must be less than or equal to to-months.",
    };
  }

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  const supabase = await createClient();

  const { data: client, error: clientErr } = await supabase
    .from("clients")
    .select("id")
    .eq("id", clientId)
    .eq("studio_id", studio.id)
    .maybeSingle();
  if (clientErr) {
    return { ok: false, error: userFacingDbFailure("check the client", clientErr, "treatment_plan_client_lookup_failed") };
  }
  if (!client) return { ok: false, error: "Client not found." };

  const id = submissionId(formData, "treatment-plan", studio.id, practitioner.id);
  if (!id) return SUBMISSION_REQUIRED;
  const values = {
    name,
    suggested_visit_count: suggested,
    primary_area: primaryArea,
    treatment_areas: treatmentAreas,
    estimated_timeline_months_min: tlMinParsed.value,
    estimated_timeline_months_max: tlMaxParsed.value,
  };
  const { data: createdPlan, error } = await supabase
    .from("treatment_plans")
    .insert({
      id,
      client_id: clientId,
      studio_id: studio.id,
      status: "active",
      created_by_practitioner_id: practitioner.id,
      ...values,
    })
    .select("id")
    .single();
  if (error?.code === "23505") {
    const { data: existing, error: lookupError } = await supabase.from("treatment_plans")
      .select("name, suggested_visit_count, primary_area, treatment_areas, estimated_timeline_months_min, estimated_timeline_months_max")
      .eq("id", id).eq("studio_id", studio.id).eq("client_id", clientId)
      .eq("created_by_practitioner_id", practitioner.id).eq("status", "active").maybeSingle();
    if (!lookupError && existing && !matchesSubmission(existing, values)) return SUBMISSION_CONFLICT;
    if (!lookupError && existing) {
      const { data: stages, error: stageError } = await supabase.from("treatment_plan_stages")
        .select("id").eq("studio_id", studio.id).eq("plan_id", id).limit(1);
      if (!stageError && stages?.length) return { ok: true };
      return { ok: false, error: "Plan setup is not confirmed yet. Refresh to check the plan." };
    }
  }
  if (error || !createdPlan) {
    return {
      ok: false,
      error: userFacingDbFailure("create the plan", error, "treatment_plan_create_failed"),
    };
  }

  const stageRows = DEFAULT_PLAN_STAGES.map((s, i) => ({
    plan_id: createdPlan.id,
    studio_id: studio.id,
    sort_order: i + 1,
    name: s.name,
    how_often_unit: s.howOftenUnit,
    visit_length_minutes: s.visitLengthMinutes,
    stage_length_value: s.stageLengthValue,
    stage_length_unit: s.stageLengthUnit,
    notes: null,
  }));
  const { error: stagesErr } = await supabase
    .from("treatment_plan_stages")
    .insert(stageRows);
  if (stagesErr) {
    await supabase
      .from("treatment_plans")
      .update({ status: "closed" })
      .eq("id", createdPlan.id);
    return {
      ok: false,
      error: userFacingDbFailure("set up the plan stages", stagesErr, "treatment_plan_stages_setup_failed"),
    };
  }

  revalidatePath(`/clients/${clientId}`);
  return { ok: true };
}

export async function closeTreatmentPlanAction(
  formData: FormData,
): Promise<ActionResult> {
  const planId = trimmed(formData.get("plan_id"));
  const clientId = trimmed(formData.get("client_id"));

  const check = await verifyPlanForCurrentStudio(planId, clientId, true);
  if (!check.ok) return check;

  const { practitioner } = await getCurrentPractitionerWithStudio();
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("treatment_plans")
    .update({
      status: "closed",
      closed_at: new Date().toISOString(),
      closed_by_practitioner_id: practitioner.id,
    })
    .eq("id", planId)
    .eq("studio_id", check.studioId)
    .eq("client_id", clientId)
    .eq("status", "active")
    .select("id");
  if (error) {
    return { ok: false, error: userFacingDbFailure("close the plan", error, "treatment_plan_close_failed") };
  }
  if (!data || data.length === 0) {
    return {
      ok: false,
      error: "That plan changed before it could be closed. Reload and try again.",
    };
  }

  revalidatePath(`/clients/${clientId}`);
  revalidatePath(`/clients/${clientId}/sessions`);
  return { ok: true };
}

export async function attachChartEntryToPlanAction(
  formData: FormData,
): Promise<ActionResult> {
  const sessionId = trimmed(formData.get("session_id"));
  const planId = trimmed(formData.get("plan_id"));
  const clientId = trimmed(formData.get("client_id"));
  if (!sessionId) return { ok: false, error: "Missing session id." };
  if (!planId) return { ok: false, error: "Missing plan id." };
  if (!clientId) return { ok: false, error: "Missing client id." };

  await getCurrentPractitionerWithStudio();
  const supabase = await createClient();

  const { error } = await supabase.rpc("set_session_treatment_plan", {
    p_session_id: sessionId,
    p_client_id: clientId,
    p_plan_id: planId,
    p_expected_plan_id: trimmed(formData.get("expected_plan_id")) || null,
  });
  if (isChangedElsewhere(error)) return { ok: false, error: CHANGED_ELSEWHERE_RELOAD_MESSAGE };
  if (error) {
    const mapped = mapSessionCommandError(error);
    if (
      mapped === "Plan not found." ||
      mapped === "Cannot attach to a closed plan." ||
      mapped === "Plan does not belong to this client."
    ) {
      return { ok: false, error: mapped };
    }
    return { ok: false, error: `Failed to attach session: ${mapped}` };
  }

  revalidatePath(`/clients/${clientId}`);
  revalidatePath(`/clients/${clientId}/sessions/${sessionId}`);
  return { ok: true };
}

export async function detachChartEntryFromPlanAction(
  formData: FormData,
): Promise<ActionResult> {
  const sessionId = trimmed(formData.get("session_id"));
  const clientId = trimmed(formData.get("client_id"));
  if (!sessionId) return { ok: false, error: "Missing session id." };
  if (!clientId) return { ok: false, error: "Missing client id." };

  await getCurrentPractitionerWithStudio();
  const supabase = await createClient();

  const { error } = await supabase.rpc("set_session_treatment_plan", {
    p_session_id: sessionId,
    p_client_id: clientId,
    p_plan_id: null,
    p_expected_plan_id: trimmed(formData.get("expected_plan_id")) || null,
  });
  if (isChangedElsewhere(error)) return { ok: false, error: CHANGED_ELSEWHERE_RELOAD_MESSAGE };
  if (error) {
    return { ok: false, error: `Failed to detach session: ${mapSessionCommandError(error)}` };
  }

  revalidatePath(`/clients/${clientId}`);
  revalidatePath(`/clients/${clientId}/sessions/${sessionId}`);
  return { ok: true };
}

function parseStageInt(
  value: FormDataEntryValue | null,
  min: number,
  max: number,
): number | null {
  const t = trimmed(value);
  if (!t) return null;
  const n = parseInt(t, 10);
  if (!Number.isFinite(n)) return null;
  if (n < min || n > max) return null;
  return n;
}

function isHowOftenUnit(v: string): v is TreatmentPlanStageHowOftenUnit {
  return (HOW_OFTEN_VALUES as ReadonlyArray<string>).includes(v);
}

function isStageLengthUnit(v: string): v is TreatmentPlanStageLengthUnit {
  return (STAGE_LENGTH_UNIT_VALUES as ReadonlyArray<string>).includes(v);
}

async function verifyPlanForCurrentStudio(
  planId: string,
  clientId: string,
  requireActive: boolean,
): Promise<
  | { ok: true; studioId: string; planStudioId: string; practitionerId: string }
  | { ok: false; error: string }
> {
  if (!planId) return { ok: false, error: "Missing plan id." };
  if (!clientId) return { ok: false, error: "Missing client id." };

  const { studio, practitioner } = await getCurrentPractitionerWithStudio();
  const supabase = await createClient();
  const { data: plan, error } = await supabase
    .from("treatment_plans")
    .select("id, status, client_id, studio_id")
    .eq("id", planId)
    .eq("studio_id", studio.id)
    .maybeSingle();
  if (error) {
    return { ok: false, error: userFacingDbFailure("load the plan", error, "treatment_plan_lookup_failed") };
  }
  if (!plan) return { ok: false, error: "Plan not found." };
  if (plan.client_id !== clientId) {
    return { ok: false, error: "Plan does not belong to this client." };
  }
  if (requireActive && plan.status !== "active") {
    return { ok: false, error: "This plan is closed and cannot be edited." };
  }
  return { ok: true, studioId: studio.id, planStudioId: plan.studio_id, practitionerId: practitioner.id };
}

export async function updateTreatmentPlanNotesAction(
  formData: FormData,
): Promise<ActionResult> {
  const planId = trimmed(formData.get("plan_id"));
  const clientId = trimmed(formData.get("client_id"));

  const check = await verifyPlanForCurrentStudio(planId, clientId, true);
  if (!check.ok) return check;

  const practitionerRaw = trimmed(formData.get("practitioner_notes"));
  const practitioner = practitionerRaw.length === 0 ? null : practitionerRaw;

  const overrideRaw = trimmed(formData.get("treatment_goal_minutes_override"));
  let override: number | null = null;
  if (overrideRaw.length > 0) {
    const parsed = parseStageInt(overrideRaw, 1, GOAL_MINUTES_OVERRIDE_MAX);
    if (parsed == null) {
      return {
        ok: false,
        error: `Estimated total override must be between 1 and ${GOAL_MINUTES_OVERRIDE_MAX} minutes.`,
      };
    }
    override = parsed;
  }

  const areasParsed = parseTreatmentAreasFromFormData(formData);
  if (!areasParsed.ok) return { ok: false, error: areasParsed.error };

  let updateTreatmentAreas = false;
  let updatePrimaryArea = false;
  let nextTreatmentAreas: string[] | null = null;
  let nextPrimaryArea: string | null = null;

  if (areasParsed.value !== null) {
    updateTreatmentAreas = true;
    updatePrimaryArea = true;
    nextTreatmentAreas =
      areasParsed.value.length === 0 ? null : areasParsed.value;
    nextPrimaryArea =
      nextTreatmentAreas != null && nextTreatmentAreas.length > 0
        ? nextTreatmentAreas[0]
        : null;
  } else {
    const primaryAreaEntry = formData.get("primary_area");
    if (primaryAreaEntry !== null) {
      updatePrimaryArea = true;
      const trimmedArea = trimmed(primaryAreaEntry);
      if (trimmedArea.length > PRIMARY_AREA_MAX) {
        return {
          ok: false,
          error: `Primary area must be ${PRIMARY_AREA_MAX} characters or fewer.`,
        };
      }
      nextPrimaryArea = trimmedArea.length === 0 ? null : trimmedArea;
    }
  }

  const tlMinEntry = formData.get("estimated_timeline_months_min");
  const tlMaxEntry = formData.get("estimated_timeline_months_max");
  const updateTimelineMin = tlMinEntry !== null;
  const updateTimelineMax = tlMaxEntry !== null;
  let nextTimelineMin: number | null = null;
  let nextTimelineMax: number | null = null;
  if (updateTimelineMin) {
    const parsedMin = parseTimelineMonths(tlMinEntry);
    if (!parsedMin.ok) return { ok: false, error: parsedMin.error };
    nextTimelineMin = parsedMin.value;
  }
  if (updateTimelineMax) {
    const parsedMax = parseTimelineMonths(tlMaxEntry);
    if (!parsedMax.ok) return { ok: false, error: parsedMax.error };
    nextTimelineMax = parsedMax.value;
  }
  if (
    updateTimelineMin &&
    updateTimelineMax &&
    nextTimelineMin != null &&
    nextTimelineMax != null &&
    nextTimelineMin > nextTimelineMax
  ) {
    return {
      ok: false,
      error: "Timeline from-months must be less than or equal to to-months.",
    };
  }

  const supabase = await createClient();
  const update: {
    practitioner_notes: string | null;
    treatment_goal_minutes_override: number | null;
    primary_area?: string | null;
    treatment_areas?: string[] | null;
    estimated_timeline_months_min?: number | null;
    estimated_timeline_months_max?: number | null;
  } = {
    practitioner_notes: practitioner,
    treatment_goal_minutes_override: override,
  };
  if (updateTreatmentAreas) update.treatment_areas = nextTreatmentAreas;
  if (updatePrimaryArea) update.primary_area = nextPrimaryArea;
  if (updateTimelineMin) {
    update.estimated_timeline_months_min = nextTimelineMin;
  }
  if (updateTimelineMax) {
    update.estimated_timeline_months_max = nextTimelineMax;
  }

  const { error } = await supabase
    .from("treatment_plans")
    .update(update)
    .eq("id", planId)
    .eq("studio_id", check.studioId);
  if (error) {
    return { ok: false, error: userFacingDbFailure("save the plan notes", error, "treatment_plan_notes_save_failed") };
  }

  revalidatePath(`/clients/${clientId}`);
  return { ok: true };
}

export async function createTreatmentPlanStageAction(
  formData: FormData,
): Promise<ActionResult> {
  const planId = trimmed(formData.get("plan_id"));
  const clientId = trimmed(formData.get("client_id"));

  const check = await verifyPlanForCurrentStudio(planId, clientId, true);
  if (!check.ok) return check;

  const nameRaw = trimmed(formData.get("name"));
  const name = nameRaw.length === 0 ? null : nameRaw;
  if (name && name.length > STAGE_NAME_MAX) {
    return {
      ok: false,
      error: `Stage name must be ${STAGE_NAME_MAX} characters or fewer.`,
    };
  }

  const howOftenRaw = trimmed(formData.get("how_often_unit"));
  if (!isHowOftenUnit(howOftenRaw)) {
    return { ok: false, error: "Pick how often visits should happen." };
  }

  const visitLength = parseStageInt(
    formData.get("visit_length_minutes"),
    VISIT_LENGTH_MIN,
    VISIT_LENGTH_MAX,
  );
  if (visitLength == null) {
    return {
      ok: false,
      error: `Visit length must be between ${VISIT_LENGTH_MIN} and ${VISIT_LENGTH_MAX} minutes.`,
    };
  }

  const stageLengthValue = parseStageInt(
    formData.get("stage_length_value"),
    STAGE_LENGTH_MIN,
    STAGE_LENGTH_MAX,
  );
  if (stageLengthValue == null) {
    return {
      ok: false,
      error: `Stage length must be between ${STAGE_LENGTH_MIN} and ${STAGE_LENGTH_MAX}.`,
    };
  }

  const stageLengthUnitRaw = trimmed(formData.get("stage_length_unit"));
  if (!isStageLengthUnit(stageLengthUnitRaw)) {
    return { ok: false, error: "Pick weeks or months for stage length." };
  }

  const notesRaw = trimmed(formData.get("notes"));
  const notes = notesRaw.length === 0 ? null : notesRaw;

  const supabase = await createClient();
  const { data: maxRow } = await supabase
    .from("treatment_plan_stages")
    .select("sort_order")
    .eq("plan_id", planId)
    .order("sort_order", { ascending: false })
    .limit(1)
    .maybeSingle();
  const nextSortOrder = (maxRow?.sort_order ?? 0) + 1;

  const id = submissionId(formData, "treatment-plan-stage", check.studioId, check.practitionerId);
  if (!id) return SUBMISSION_REQUIRED;
  const values = {
    name,
    how_often_unit: howOftenRaw,
    visit_length_minutes: visitLength,
    stage_length_value: stageLengthValue,
    stage_length_unit: stageLengthUnitRaw,
    notes,
  };
  const { error } = await supabase.from("treatment_plan_stages").insert({
    id,
    plan_id: planId,
    studio_id: check.planStudioId,
    sort_order: nextSortOrder,
    ...values,
  });
  if (error?.code === "23505") {
    const { data, error: lookupError } = await supabase.from("treatment_plan_stages")
      .select("name, how_often_unit, visit_length_minutes, stage_length_value, stage_length_unit, notes")
      .eq("id", id).eq("studio_id", check.studioId).eq("plan_id", planId).maybeSingle();
    if (!lookupError && data && !matchesSubmission(data, values)) return SUBMISSION_CONFLICT;
    if (!lookupError && data) return { ok: true };
  }
  if (error) {
    return { ok: false, error: userFacingDbFailure("add the stage", error, "treatment_plan_stage_add_failed") };
  }

  revalidatePath(`/clients/${clientId}`);
  return { ok: true };
}

export async function updateTreatmentPlanStageAction(
  formData: FormData,
): Promise<ActionResult> {
  const stageId = trimmed(formData.get("stage_id"));
  const planId = trimmed(formData.get("plan_id"));
  const clientId = trimmed(formData.get("client_id"));
  if (!stageId) return { ok: false, error: "Missing stage id." };

  const check = await verifyPlanForCurrentStudio(planId, clientId, true);
  if (!check.ok) return check;

  const nameRaw = trimmed(formData.get("name"));
  const name = nameRaw.length === 0 ? null : nameRaw;
  if (name && name.length > STAGE_NAME_MAX) {
    return {
      ok: false,
      error: `Stage name must be ${STAGE_NAME_MAX} characters or fewer.`,
    };
  }

  const howOftenRaw = trimmed(formData.get("how_often_unit"));
  if (!isHowOftenUnit(howOftenRaw)) {
    return { ok: false, error: "Pick how often visits should happen." };
  }

  const visitLength = parseStageInt(
    formData.get("visit_length_minutes"),
    VISIT_LENGTH_MIN,
    VISIT_LENGTH_MAX,
  );
  if (visitLength == null) {
    return {
      ok: false,
      error: `Visit length must be between ${VISIT_LENGTH_MIN} and ${VISIT_LENGTH_MAX} minutes.`,
    };
  }

  const stageLengthValue = parseStageInt(
    formData.get("stage_length_value"),
    STAGE_LENGTH_MIN,
    STAGE_LENGTH_MAX,
  );
  if (stageLengthValue == null) {
    return {
      ok: false,
      error: `Stage length must be between ${STAGE_LENGTH_MIN} and ${STAGE_LENGTH_MAX}.`,
    };
  }

  const stageLengthUnitRaw = trimmed(formData.get("stage_length_unit"));
  if (!isStageLengthUnit(stageLengthUnitRaw)) {
    return { ok: false, error: "Pick weeks or months for stage length." };
  }

  const notesRaw = trimmed(formData.get("notes"));
  const notes = notesRaw.length === 0 ? null : notesRaw;

  const supabase = await createClient();
  const { error } = await supabase
    .from("treatment_plan_stages")
    .update({
      name,
      how_often_unit: howOftenRaw,
      visit_length_minutes: visitLength,
      stage_length_value: stageLengthValue,
      stage_length_unit: stageLengthUnitRaw,
      notes,
    })
    .eq("id", stageId)
    .eq("plan_id", planId)
    .eq("studio_id", check.studioId);
  if (error) {
    return { ok: false, error: userFacingDbFailure("update the stage", error, "treatment_plan_stage_update_failed") };
  }

  revalidatePath(`/clients/${clientId}`);
  return { ok: true };
}

export async function deleteTreatmentPlanStageAction(
  formData: FormData,
): Promise<ActionResult> {
  const stageId = trimmed(formData.get("stage_id"));
  const planId = trimmed(formData.get("plan_id"));
  const clientId = trimmed(formData.get("client_id"));
  if (!stageId) return { ok: false, error: "Missing stage id." };

  const check = await verifyPlanForCurrentStudio(planId, clientId, true);
  if (!check.ok) return check;

  const supabase = await createClient();
  const { error } = await supabase
    .from("treatment_plan_stages")
    .delete()
    .eq("id", stageId)
    .eq("plan_id", planId)
    .eq("studio_id", check.studioId);
  if (error) {
    return { ok: false, error: userFacingDbFailure("remove the stage", error, "treatment_plan_stage_remove_failed") };
  }

  revalidatePath(`/clients/${clientId}`);
  return { ok: true };
}
