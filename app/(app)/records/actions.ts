"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { isValidProbeOptionKey } from "@/lib/probes";
import {
  DISCARD_PREVIOUS_LIMIT,
  previousBatchOffers,
  type OpenDisinfectantBatch,
} from "@/lib/record-keeping/disinfectant-batch-line";

export type RecordActionResult =
  | { ok: true; warning?: string }
  | { ok: false; error: string };

const GENERIC_ERROR = "Couldn't save this record. Please try again.";

// Constraint: a limit here cuts silently, so only ids and dates take one; text uses refuseLongText.
function str(v: FormDataEntryValue | null, max?: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

const TEXT_LIMITS: Readonly<Record<string, { label: string; max: number }>> = {
  exposure_details: { label: "How the exposure occurred", max: 10_000 },
  action_taken: { label: "Action taken", max: 10_000 },
  notes: { label: "Notes", max: 10_000 },
  exposed_person_full_name: { label: "Exposed person's full name", max: 200 },
  exposed_person_address: { label: "Address", max: 400 },
  exposed_person_phone: { label: "Phone", max: 60 },
  staff_involved_name: { label: "Staff involved", max: 200 },
  item_description: { label: "Item description", max: 300 },
  manufacturer_name: { label: "Manufacturer name", max: 200 },
  amount_purchased: { label: "Amount purchased", max: 100 },
  lot_number: { label: "Lot #", max: 120 },
  disinfectant_name: { label: "Disinfectant name", max: 200 },
  concentration: { label: "Concentration", max: 100 },
  operator_name: { label: "Operator name", max: 200 },
};

function refuseLongText(formData: FormData): { ok: false; error: string } | null {
  for (const [field, { label, max }] of Object.entries(TEXT_LIMITS)) {
    const length = str(formData.get(field)).replace(/\r\n/g, "\n").length;
    if (length > max) {
      return {
        ok: false,
        error: `Not saved. “${label}” is too long: ${length.toLocaleString("en-US")} characters, and the limit is ${max.toLocaleString("en-US")}. Shorten it and save again.`,
      };
    }
  }
  return null;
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
    operator_name: str(formData.get("operator_name")) || fallbackName,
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
  const tooLong = refuseLongText(formData);
  if (tooLong) return tooLong;
  const datePurchased = dateStr(formData.get("date_purchased"));
  const itemDescription = str(formData.get("item_description"));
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
  const { error } = await supabase.from("record_keeping_sterile_items").insert({
    studio_id: studioId,
    date_purchased: datePurchased,
    item_description: itemDescription,
    manufacturer_name: str(formData.get("manufacturer_name")),
    amount_purchased: str(formData.get("amount_purchased")),
    lot_number: str(formData.get("lot_number")),
    expiry_date: expiry || null,
    date_discarded: dateStr(formData.get("date_discarded")) || null,
    notes: str(formData.get("notes")) || null,
    probe_key: probeKey.value,
    created_by_practitioner_id: practitionerId,
  });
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
  const tooLong = refuseLongText(formData);
  if (tooLong) return tooLong;
  const datePrepared = dateStr(formData.get("date_prepared"));
  const name = str(formData.get("disinfectant_name"));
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
  const { error } = await supabase
    .from("record_keeping_disinfectants")
    .insert({
      studio_id: studioId,
      date_prepared: datePrepared,
      disinfectant_name: name,
      concentration: str(formData.get("concentration")),
      discard_due_date: discardDue || null,
      date_discarded: discarded || null,
      operator_practitioner_id: operator.operator_practitioner_id,
      operator_name: operator.operator_name,
      notes: str(formData.get("notes")) || null,
      created_by_practitioner_id: practitionerId,
    });
  if (error) return { ok: false, error: GENERIC_ERROR };
  const discardIds = Array.from(
    new Set(formData.getAll("discard_previous_id").map((v) => str(v, 60)).filter(Boolean)),
  ).slice(0, DISCARD_PREVIOUS_LIMIT);
  const warning =
    discardIds.length > 0
      ? await discardPreviousDisinfectantBatches(supabase, studioId, discardIds, {
          disinfectant_name: name,
          concentration: str(formData.get("concentration")),
          date_prepared: datePrepared,
        })
      : undefined;
  revalidatePath("/records");
  return warning ? { ok: true, warning } : { ok: true };
}

const DISCARD_PREVIOUS_WARNING =
  "The new batch was saved, but the earlier batch was not marked discarded. Open it from the logbook to mark it.";
const DISCARD_PREVIOUS_PARTIAL_WARNING =
  "The new batch was saved, but only some of the earlier batches were marked discarded. Check the others in the logbook.";

// Constraint: session client only, so the 0086 audit trigger records the signed-in member as who discarded it.
async function discardPreviousDisinfectantBatches(
  supabase: Awaited<ReturnType<typeof createClient>>,
  studioId: string,
  ids: string[],
  next: { disinfectant_name: string; concentration: string; date_prepared: string },
): Promise<string | undefined> {
  const { data: candidates, error: lookupError } = await supabase
    .from("record_keeping_disinfectants")
    .select("id, disinfectant_name, concentration, date_prepared, date_discarded")
    .eq("studio_id", studioId)
    .in("id", ids)
    .is("date_discarded", null);
  if (lookupError) return DISCARD_PREVIOUS_WARNING;
  const eligible = previousBatchOffers((candidates ?? []) as OpenDisinfectantBatch[], next);
  if (eligible.length !== ids.length) return DISCARD_PREVIOUS_WARNING;
  let marked = 0;
  for (const batch of eligible) {
    let write = supabase
      .from("record_keeping_disinfectants")
      .update({ date_discarded: next.date_prepared })
      .eq("studio_id", studioId)
      .eq("id", batch.id)
      .is("date_discarded", null)
      .eq("disinfectant_name", batch.disinfectant_name)
      .eq("date_prepared", batch.date_prepared);
    write = batch.concentration == null ? write.is("concentration", null) : write.eq("concentration", batch.concentration);
    const { data: updated, error } = await write.select("id");
    if (!error && updated?.length === 1) marked += 1;
  }
  if (marked === eligible.length) return undefined;
  return marked === 0 ? DISCARD_PREVIOUS_WARNING : DISCARD_PREVIOUS_PARTIAL_WARNING;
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
  const tooLong = refuseLongText(formData);
  if (tooLong) return tooLong;
  const incidentDate = dateStr(formData.get("incident_date"));
  const exposedName = str(formData.get("exposed_person_full_name"));
  if (!incidentDate || !exposedName) {
    return {
      ok: false,
      error: "Incident date and the exposed person's full name are required.",
    };
  }
  const supabase = await createClient();
  const { error } = await supabase
    .from("record_keeping_exposure_incidents")
    .insert({
      studio_id: studioId,
      incident_date: incidentDate,
      exposed_person_full_name: exposedName,
      exposed_person_address: str(formData.get("exposed_person_address")),
      exposed_person_phone: str(formData.get("exposed_person_phone")),
      exposure_details: str(formData.get("exposure_details")),
      action_taken: str(formData.get("action_taken")),
      staff_involved_name: str(formData.get("staff_involved_name")),
      notes: str(formData.get("notes")) || null,
      created_by_practitioner_id: practitionerId,
    });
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
  const tooLong = refuseLongText(formData);
  if (tooLong) return tooLong;
  const recordId = str(formData.get("record_id"), 60);
  const datePurchased = dateStr(formData.get("date_purchased"));
  const itemDescription = str(formData.get("item_description"));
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
      manufacturer_name: str(formData.get("manufacturer_name")),
      amount_purchased: str(formData.get("amount_purchased")),
      lot_number: str(formData.get("lot_number")),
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
  const tooLong = refuseLongText(formData);
  if (tooLong) return tooLong;
  const recordId = str(formData.get("record_id"), 60);
  const datePrepared = dateStr(formData.get("date_prepared"));
  const name = str(formData.get("disinfectant_name"));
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
      concentration: str(formData.get("concentration")),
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
  const tooLong = refuseLongText(formData);
  if (tooLong) return tooLong;
  const recordId = str(formData.get("record_id"), 60);
  const incidentDate = dateStr(formData.get("incident_date"));
  const exposedName = str(formData.get("exposed_person_full_name"));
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
      exposed_person_address: str(formData.get("exposed_person_address")),
      exposed_person_phone: str(formData.get("exposed_person_phone")),
      exposure_details: str(formData.get("exposure_details")),
      action_taken: str(formData.get("action_taken")),
      staff_involved_name: str(formData.get("staff_involved_name")),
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
