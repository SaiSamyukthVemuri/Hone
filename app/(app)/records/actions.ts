"use server";

import { matchesSubmission, submissionId, SUBMISSION_CONFLICT, SUBMISSION_REQUIRED } from "@/lib/actions/submission";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { isValidProbeOptionKey } from "@/lib/probes";

export type RecordActionResult = { ok: true } | { ok: false; error: string };

const GENERIC_ERROR = "Couldn't save this record. Please try again.";

function str(v: FormDataEntryValue | null, max = 2000): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function resolveProbeKeyField(
  formData: FormData,
): { ok: true; value: string | null } | { ok: false; error: string } {
  const raw = str(formData.get("probe_key"), 120);
  if (!raw) return { ok: true, value: null };
  if (!isValidProbeOptionKey(raw)) {
    return { ok: false, error: "That probe selection is not recognized." };
  }
  return { ok: true, value: raw };
}

function dateStr(v: FormDataEntryValue | null): string {
  const s = str(v, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "";
}

const OTHER_OPERATOR = "__other__";

async function resolveOperator(
  supabase: Awaited<ReturnType<typeof createClient>>,
  studioId: string,
  formData: FormData,
  fallbackName: string,
): Promise<{ operator_practitioner_id: string | null; operator_name: string }> {
  const selId = str(formData.get("operator_practitioner_id"), 60);
  if (selId && selId !== OTHER_OPERATOR) {
    const { data } = await supabase
      .from("practitioners")
      .select("id, display_name, email")
      .eq("id", selId)
      .eq("studio_id", studioId)
      .eq("active", true)
      .maybeSingle();
    if (data) {
      return {
        operator_practitioner_id: data.id as string,
        operator_name:
          (data.display_name as string | null)?.trim() || (data.email as string),
      };
    }
  }
  return {
    operator_practitioner_id: null,
    operator_name: str(formData.get("operator_name"), 200) || fallbackName,
  };
}

export async function addSterileItemRecordAction(
  formData: FormData,
): Promise<RecordActionResult> {
  let practitionerId: string, studioId: string;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    practitionerId = practitioner.id;
    studioId = studio.id;
  } catch {
    return { ok: false, error: GENERIC_ERROR };
  }
  const datePurchased = dateStr(formData.get("date_purchased"));
  const itemDescription = str(formData.get("item_description"), 300);
  if (!datePurchased || !itemDescription) {
    return {
      ok: false,
      error: "Date purchased and item description are required.",
    };
  }
  const expiry = dateStr(formData.get("expiry_date"));
  const probeKey = resolveProbeKeyField(formData);
  if (!probeKey.ok) return probeKey;
  const supabase = await createClient();
  const id = submissionId(formData, "record_keeping_sterile_items", studioId, practitionerId);
  if (!id) return SUBMISSION_REQUIRED;
  const values = {
    date_purchased: datePurchased,
    item_description: itemDescription,
    manufacturer_name: str(formData.get("manufacturer_name"), 200),
    amount_purchased: str(formData.get("amount_purchased"), 100),
    lot_number: str(formData.get("lot_number"), 120),
    expiry_date: expiry || null,
    date_discarded: dateStr(formData.get("date_discarded")) || null,
    notes: str(formData.get("notes")) || null,
    probe_key: probeKey.value,
  };
  const { error } = await supabase.from("record_keeping_sterile_items").insert({
    id,
    studio_id: studioId,
    created_by_practitioner_id: practitionerId,
    ...values,
  });
  if (error?.code === "23505") {
    const { data, error: lookupError } = await supabase.from("record_keeping_sterile_items")
      .select("date_purchased, item_description, manufacturer_name, amount_purchased, lot_number, expiry_date, date_discarded, notes, probe_key")
      .eq("id", id).eq("studio_id", studioId).eq("created_by_practitioner_id", practitionerId).maybeSingle();
    if (!lookupError && data && !matchesSubmission(data, values)) return SUBMISSION_CONFLICT;
    if (!lookupError && data) return { ok: true };
  }
  if (error) return { ok: false, error: GENERIC_ERROR };
  revalidatePath("/records");
  return { ok: true };
}

export async function addDisinfectantRecordAction(
  formData: FormData,
): Promise<RecordActionResult> {
  let practitionerId: string, studioId: string, operatorFallback: string;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    practitionerId = practitioner.id;
    studioId = studio.id;
    operatorFallback = practitioner.display_name?.trim() || practitioner.email;
  } catch {
    return { ok: false, error: GENERIC_ERROR };
  }
  const datePrepared = dateStr(formData.get("date_prepared"));
  const name = str(formData.get("disinfectant_name"), 200);
  if (!datePrepared || !name) {
    return {
      ok: false,
      error: "Date prepared and disinfectant name are required.",
    };
  }
  const discarded = dateStr(formData.get("date_discarded"));
  const discardDue = dateStr(formData.get("discard_due_date"));
  const supabase = await createClient();
  const operator = await resolveOperator(
    supabase,
    studioId,
    formData,
    operatorFallback,
  );
  const id = submissionId(formData, "record_keeping_disinfectants", studioId, practitionerId);
  if (!id) return SUBMISSION_REQUIRED;
  const values = {
    date_prepared: datePrepared,
    disinfectant_name: name,
    concentration: str(formData.get("concentration"), 100),
    discard_due_date: discardDue || null,
    date_discarded: discarded || null,
    operator_practitioner_id: operator.operator_practitioner_id,
    operator_name: operator.operator_name,
    notes: str(formData.get("notes")) || null,
  };
  const { error } = await supabase
    .from("record_keeping_disinfectants")
    .insert({
      id,
      studio_id: studioId,
      created_by_practitioner_id: practitionerId,
      ...values,
    });
  if (error?.code === "23505") {
    const { data, error: lookupError } = await supabase.from("record_keeping_disinfectants")
      .select("date_prepared, disinfectant_name, concentration, discard_due_date, date_discarded, operator_practitioner_id, operator_name, notes")
      .eq("id", id).eq("studio_id", studioId).eq("created_by_practitioner_id", practitionerId).maybeSingle();
    if (!lookupError && data && !matchesSubmission(data, values)) return SUBMISSION_CONFLICT;
    if (!lookupError && data) return { ok: true };
  }
  if (error) return { ok: false, error: GENERIC_ERROR };
  revalidatePath("/records");
  return { ok: true };
}

export async function addExposureIncidentRecordAction(
  formData: FormData,
): Promise<RecordActionResult> {
  let practitionerId: string, studioId: string;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    practitionerId = practitioner.id;
    studioId = studio.id;
  } catch {
    return { ok: false, error: GENERIC_ERROR };
  }
  const incidentDate = dateStr(formData.get("incident_date"));
  const exposedName = str(formData.get("exposed_person_full_name"), 200);
  if (!incidentDate || !exposedName) {
    return {
      ok: false,
      error: "Incident date and the exposed person's full name are required.",
    };
  }
  const supabase = await createClient();
  const id = submissionId(formData, "record_keeping_exposure_incidents", studioId, practitionerId);
  if (!id) return SUBMISSION_REQUIRED;
  const values = {
    incident_date: incidentDate,
    exposed_person_full_name: exposedName,
    exposed_person_address: str(formData.get("exposed_person_address"), 400),
    exposed_person_phone: str(formData.get("exposed_person_phone"), 60),
    exposure_details: str(formData.get("exposure_details")),
    action_taken: str(formData.get("action_taken")),
    staff_involved_name: str(formData.get("staff_involved_name"), 200),
    notes: str(formData.get("notes")) || null,
  };
  const { error } = await supabase
    .from("record_keeping_exposure_incidents")
    .insert({
      id,
      studio_id: studioId,
      created_by_practitioner_id: practitionerId,
      ...values,
    });
  if (error?.code === "23505") {
    const { data, error: lookupError } = await supabase.from("record_keeping_exposure_incidents")
      .select("incident_date, exposed_person_full_name, exposed_person_address, exposed_person_phone, exposure_details, action_taken, staff_involved_name, notes")
      .eq("id", id).eq("studio_id", studioId).eq("created_by_practitioner_id", practitionerId).maybeSingle();
    if (!lookupError && data && !matchesSubmission(data, values)) return SUBMISSION_CONFLICT;
    if (!lookupError && data) return { ok: true };
  }
  if (error) return { ok: false, error: GENERIC_ERROR };
  revalidatePath("/records");
  return { ok: true };
}

export async function markAftercareExplainedAction(
  formData: FormData,
): Promise<RecordActionResult> {
  try {
    await getCurrentPractitionerWithStudio();
  } catch {
    return { ok: false, error: GENERIC_ERROR };
  }
  const sessionId = str(formData.get("session_id"), 60);
  const explainedRaw = str(formData.get("explained"), 10);
  if (explainedRaw !== "true" && explainedRaw !== "false") {
    return { ok: false, error: GENERIC_ERROR };
  }
  const explained = explainedRaw === "true";
  if (!sessionId) return { ok: false, error: GENERIC_ERROR };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_session_aftercare_explained", {
    p_session_id: sessionId,
    p_explained: explained,
  });
  if (error) return { ok: false, error: GENERIC_ERROR };
  revalidatePath("/records");
  return { ok: true };
}

export async function updateSterileItemRecordAction(
  formData: FormData,
): Promise<RecordActionResult> {
  let studioId: string;
  try {
    const { studio } = await getCurrentPractitionerWithStudio();
    studioId = studio.id;
  } catch {
    return { ok: false, error: GENERIC_ERROR };
  }
  const recordId = str(formData.get("record_id"), 60);
  const datePurchased = dateStr(formData.get("date_purchased"));
  const itemDescription = str(formData.get("item_description"), 300);
  if (!recordId || !datePurchased || !itemDescription) {
    return {
      ok: false,
      error: "Date purchased and item description are required.",
    };
  }
  const expiry = dateStr(formData.get("expiry_date"));
  const probeKey = resolveProbeKeyField(formData);
  if (!probeKey.ok) return probeKey;
  const supabase = await createClient();
  const { error } = await supabase
    .from("record_keeping_sterile_items")
    .update({
      date_purchased: datePurchased,
      item_description: itemDescription,
      manufacturer_name: str(formData.get("manufacturer_name"), 200),
      amount_purchased: str(formData.get("amount_purchased"), 100),
      lot_number: str(formData.get("lot_number"), 120),
      expiry_date: expiry || null,
      date_discarded: dateStr(formData.get("date_discarded")) || null,
      notes: str(formData.get("notes")) || null,
      probe_key: probeKey.value,
    })
    .eq("id", recordId)
    .eq("studio_id", studioId);
  if (error) return { ok: false, error: GENERIC_ERROR };
  revalidatePath("/records");
  return { ok: true };
}

export async function updateDisinfectantRecordAction(
  formData: FormData,
): Promise<RecordActionResult> {
  let studioId: string, operatorFallback: string;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    studioId = studio.id;
    operatorFallback = practitioner.display_name?.trim() || practitioner.email;
  } catch {
    return { ok: false, error: GENERIC_ERROR };
  }
  const recordId = str(formData.get("record_id"), 60);
  const datePrepared = dateStr(formData.get("date_prepared"));
  const name = str(formData.get("disinfectant_name"), 200);
  if (!recordId || !datePrepared || !name) {
    return {
      ok: false,
      error: "Date prepared and disinfectant name are required.",
    };
  }
  const discarded = dateStr(formData.get("date_discarded"));
  const discardDue = dateStr(formData.get("discard_due_date"));
  const supabase = await createClient();
  const operator = await resolveOperator(
    supabase,
    studioId,
    formData,
    operatorFallback,
  );
  const { data: updated, error } = await supabase
    .from("record_keeping_disinfectants")
    .update({
      date_prepared: datePrepared,
      disinfectant_name: name,
      concentration: str(formData.get("concentration"), 100),
      discard_due_date: discardDue || null,
      date_discarded: discarded || null,
      operator_practitioner_id: operator.operator_practitioner_id,
      operator_name: operator.operator_name,
      notes: str(formData.get("notes")) || null,
    })
    .eq("id", recordId)
    .eq("studio_id", studioId)
    .select("id");
  if (error || !updated || updated.length === 0) {
    return { ok: false, error: GENERIC_ERROR };
  }
  revalidatePath("/records");
  return { ok: true };
}

export async function updateExposureIncidentRecordAction(
  formData: FormData,
): Promise<RecordActionResult> {
  let studioId: string;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (practitioner.role !== "owner") {
      return {
        ok: false,
        error: "Exposure incident history is owner-only.",
      };
    }
    studioId = studio.id;
  } catch {
    return { ok: false, error: GENERIC_ERROR };
  }
  const recordId = str(formData.get("record_id"), 60);
  const incidentDate = dateStr(formData.get("incident_date"));
  const exposedName = str(formData.get("exposed_person_full_name"), 200);
  if (!recordId || !incidentDate || !exposedName) {
    return {
      ok: false,
      error: "Incident date and the exposed person's full name are required.",
    };
  }
  const supabase = await createClient();
  const { error } = await supabase
    .from("record_keeping_exposure_incidents")
    .update({
      incident_date: incidentDate,
      exposed_person_full_name: exposedName,
      exposed_person_address: str(formData.get("exposed_person_address"), 400),
      exposed_person_phone: str(formData.get("exposed_person_phone"), 60),
      exposure_details: str(formData.get("exposure_details")),
      action_taken: str(formData.get("action_taken")),
      staff_involved_name: str(formData.get("staff_involved_name"), 200),
      notes: str(formData.get("notes")) || null,
    })
    .eq("id", recordId)
    .eq("studio_id", studioId);
  if (error) return { ok: false, error: GENERIC_ERROR };
  revalidatePath("/records");
  return { ok: true };
}

const ITEM_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function setSterileItemUsedUpAction(
  itemId: string,
  usedUp: boolean,
): Promise<RecordActionResult> {
  if (typeof itemId !== "string" || !ITEM_ID_RE.test(itemId) || typeof usedUp !== "boolean") {
    return { ok: false, error: GENERIC_ERROR };
  }
  let studioId: string;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (practitioner.active === false) return { ok: false, error: GENERIC_ERROR };
    studioId = studio.id;
  } catch {
    return { ok: false, error: GENERIC_ERROR };
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("set_sterile_item_used_up", {
    p_studio_id: studioId,
    p_item_id: itemId,
    p_used_up: usedUp,
  });
  if (error) return { ok: false, error: GENERIC_ERROR };
  const result = (Array.isArray(data) ? data[0] : data)?.result as string | undefined;
  if (result === "not_found" || result === "not_member") {
    return { ok: false, error: "That record isn't in your studio's records." };
  }
  if (result !== "marked" && result !== "undone" && result !== "unchanged") {
    return { ok: false, error: GENERIC_ERROR };
  }
  revalidatePath("/records");
  return { ok: true };
}
