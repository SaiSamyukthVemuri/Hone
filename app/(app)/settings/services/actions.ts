"use server";

import { parseServiceAftercare } from "@/lib/postcare/visit-aftercare";
import { matchesSubmission, submissionId, SUBMISSION_CONFLICT, SUBMISSION_REQUIRED } from "@/lib/actions/submission";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { isServiceColorKey } from "@/lib/calendar/service-colors";
import { isMissingColumnError } from "@/lib/db/missing-column";
import { isServiceMove, type ServiceMove } from "@/lib/booking/service-order";
import { userFacingDbFailure } from "@/lib/logging/user-facing-db-failure";
import { ACTION_OK, actionFailed, type ActionResult } from "@/lib/actions/action-result";

function trimmed(value: FormDataEntryValue | null): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseCalendarColor(value: FormDataEntryValue | null): string | null {
  const v = trimmed(value);
  if (v.length === 0) return "sky";
  if (!isServiceColorKey(v)) return null;
  return v;
}

function nullable(value: FormDataEntryValue | null): string | null {
  const t = trimmed(value);
  return t.length === 0 ? null : t;
}

function parseDuration(value: FormDataEntryValue | null): number | null {
  const t = trimmed(value);
  if (!t) return null;
  const n = parseInt(t, 10);
  if (!Number.isFinite(n)) return null;
  if (n < 5 || n > 480) return null;
  return n;
}

function parsePriceCents(value: FormDataEntryValue | null): number | null {
  const t = trimmed(value);
  if (!t) return null;
  const dollars = Number(t);
  if (!Number.isFinite(dollars) || dollars < 0) return null;
  return Math.round(dollars * 100);
}

function parseModality(value: FormDataEntryValue | null): string | null {
  const t = trimmed(value).toLowerCase();
  if (!t || t === "other") return null;
  return t;
}

async function nextStudioSortOrder(studioId: string): Promise<{ ok: true; value: number } | { ok: false; error: string }> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("services")
    .select("sort_order")
    .eq("studio_id", studioId)
    .order("sort_order", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    return { ok: false, error: userFacingDbFailure("place the new service in your menu", error, "service_sort_order_read_failed") };
  }
  return { ok: true, value: (data?.sort_order ?? 0) + 10 };
}

const OWNER_ONLY_MESSAGE = "Only the studio owner can change services.";

async function assertOwner(): Promise<{ ok: true; studioId: string; practitionerId: string } | { ok: false; error: string }> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, error: OWNER_ONLY_MESSAGE };
  return { ok: true, studioId: studio.id, practitionerId: practitioner.id };
}

const NAME_REQUIRED = "Enter the service name, then save again.";
const DURATION_INVALID = "Enter a duration between 5 and 480 minutes, then save again.";
const COLOR_INVALID = "Choose a calendar colour from the list, then save again.";

export async function createServiceAction(formData: FormData): Promise<ActionResult> {
  const owner = await assertOwner();
  if (!owner.ok) return owner;
  const { studioId } = owner;
  const name = nullable(formData.get("name"));
  if (!name) return actionFailed(NAME_REQUIRED);
  const duration = parseDuration(formData.get("default_duration_minutes"));
  if (duration == null) return actionFailed(DURATION_INVALID);

  const modality = parseModality(formData.get("modality"));
  const next = await nextStudioSortOrder(studioId);
  if (!next.ok) return actionFailed(next.error);
  const sort_order = next.value;

  const supabase = await createClient();
  const id = submissionId(formData, "service", studioId, owner.practitionerId);
  const values = {
    name,
    description: nullable(formData.get("description")),
    default_duration_minutes: duration,
    price_cents: parsePriceCents(formData.get("price_dollars")),
    modality,
    pre_care_instructions: nullable(formData.get("pre_care_instructions")),
  };
  const base = { id, studio_id: studioId, sort_order, active: true, ...values };
  const calendar_color = parseCalendarColor(formData.get("calendar_color"));
  if (calendar_color === null) return actionFailed(COLOR_INVALID);
  if (!id) return SUBMISSION_REQUIRED;
  let { error } = await supabase.from("services").insert({ ...base, calendar_color });
  const legacy = error && isMissingColumnError(error, "calendar_color");
  if (legacy) {
    ({ error } = await supabase.from("services").insert(base));
  }
  if (error?.code === "23505") {
    const submitted = legacy ? values : { ...values, calendar_color };
    const services = supabase.from("services");
    const lookup = legacy
      ? services.select("name, description, default_duration_minutes, price_cents, modality, pre_care_instructions")
      : services.select("name, description, default_duration_minutes, price_cents, modality, pre_care_instructions, calendar_color");
    const { data, error: lookupError } = await lookup.eq("id", id).eq("studio_id", studioId).maybeSingle();
    if (!lookupError && data && !matchesSubmission(data, submitted)) return SUBMISSION_CONFLICT;
    if (!lookupError && data) return ACTION_OK;
  }
  if (error) return actionFailed(userFacingDbFailure("add the service", error, "add_service_failed"));
  revalidatePath("/settings/services");
  return ACTION_OK;
}

export async function updateServiceAction(formData: FormData): Promise<ActionResult> {
  const owner = await assertOwner();
  if (!owner.ok) return owner;
  const { studioId } = owner;
  const id = trimmed(formData.get("id"));
  if (!id) return actionFailed("Reload the page and try again.");

  const name = nullable(formData.get("name"));
  if (!name) return actionFailed(NAME_REQUIRED);
  const duration = parseDuration(formData.get("default_duration_minutes"));
  if (duration == null) return actionFailed(DURATION_INVALID);

  const modality = parseModality(formData.get("modality"));

  const supabase = await createClient();
  const update: Record<string, unknown> = {
    name,
    description: nullable(formData.get("description")),
    default_duration_minutes: duration,
    price_cents: parsePriceCents(formData.get("price_dollars")),
    modality,
    pre_care_instructions: nullable(formData.get("pre_care_instructions")),
    updated_at: new Date().toISOString(),
  };
  const aftercare = parseServiceAftercare(formData);
  if ("error" in aftercare) return actionFailed(aftercare.error);
  if (aftercare.include) Object.assign(update, aftercare.columns);
  const calendar_color = parseCalendarColor(formData.get("calendar_color"));
  if (calendar_color === null) return actionFailed(COLOR_INVALID);

  let { error } = await supabase
    .from("services")
    .update({ ...update, calendar_color })
    .eq("id", id)
    .eq("studio_id", studioId);
  if (error && isMissingColumnError(error, "calendar_color")) {
    ({ error } = await supabase
      .from("services")
      .update(update)
      .eq("id", id)
      .eq("studio_id", studioId));
  }
  if (error) return actionFailed(userFacingDbFailure("save the service", error, "update_service_failed"));
  revalidatePath("/settings/services");
  return ACTION_OK;
}

export async function moveServiceAction(input: {
  id: string;
  move: ServiceMove;
  expectedPosition: number | null;
}): Promise<{ ok: true; order: string[] } | { ok: false; error: string }> {
  let studioId: string;
  try {
    const owner = await assertOwner();
    if (!owner.ok) return { ok: false, error: owner.error };
    studioId = owner.studioId;
  } catch {
    return { ok: false, error: "Your session has expired. Reload the page and try again." };
  }
  if (!input.id) return { ok: false, error: "Missing service id." };
  if (!isServiceMove(input.move)) {
    return { ok: false, error: "Direction must be one of top, up, down, bottom." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("reorder_studio_service", {
    p_studio_id: studioId,
    p_service_id: input.id,
    p_move: input.move,
    p_expected_position:
      Number.isInteger(input.expectedPosition) && (input.expectedPosition as number) >= 0
        ? input.expectedPosition
        : null,
  });
  if (error) {
    revalidatePath("/settings/services");
    if (error.code === "40001" || /changed elsewhere/i.test(error.message ?? "")) {
      return {
        ok: false,
        error:
          "The service order changed while you were tapping. The list has been refreshed: try again.",
      };
    }
    return { ok: false, error: userFacingDbFailure("reorder the services", error, "service_reorder_failed") };
  }

  revalidatePath("/settings/services");
  revalidatePath("/calendar");
  return { ok: true, order: Array.isArray(data) ? (data as string[]) : [] };
}

export async function toggleServiceActiveAction(
  formData: FormData,
): Promise<ActionResult> {
  const owner = await assertOwner();
  if (!owner.ok) return owner;
  const { studioId } = owner;
  const id = trimmed(formData.get("id"));
  const active = trimmed(formData.get("active")) === "true";
  if (!id) return actionFailed("Reload the page and try again.");

  const supabase = await createClient();
  if (active) {
    const { error } = await supabase.rpc("show_studio_service", {
      p_studio_id: studioId,
      p_service_id: id,
    });
    if (error) return actionFailed(userFacingDbFailure("show the service", error, "show_service_failed"));
  } else {
    const { error } = await supabase
      .from("services")
      .update({ active, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("studio_id", studioId);
    if (error) return actionFailed(userFacingDbFailure("hide the service", error, "hide_service_failed"));
  }
  revalidatePath("/settings/services");
  revalidatePath("/calendar");
  return ACTION_OK;
}
