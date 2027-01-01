"use server";

import { parseServiceAftercare } from "@/lib/postcare/visit-aftercare";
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

async function assertOwner(): Promise<{ ok: true; studioId: string } | { ok: false; error: string }> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, error: OWNER_ONLY_MESSAGE };
  return { ok: true, studioId: studio.id };
}

const NAME_REQUIRED = "Enter the service name, then save again.";
const PAGE_OUT_OF_DATE = "This page is out of date. Reload it, then add the service again.";
const DURATION_INVALID = "Enter a duration between 5 and 480 minutes, then save again.";
const COLOR_INVALID = "Choose a calendar colour from the list, then save again.";

export async function createServiceAction(formData: FormData): Promise<ActionResult> {
  const owner = await assertOwner();
  if (!owner.ok) return owner;
  const { studioId } = owner;
  // Constraint: New create forms omit "name" so a rolled-back handler cannot publish them.
  const name = nullable(formData.get("new_service_name"));
  if (!name) return actionFailed(formData.has("new_service_name") || !formData.has("name") ? NAME_REQUIRED : PAGE_OUT_OF_DATE);
  const duration = parseDuration(formData.get("default_duration_minutes"));
  if (duration == null) return actionFailed(DURATION_INVALID);

  const modality = parseModality(formData.get("modality"));
  const calendar_color = parseCalendarColor(formData.get("calendar_color"));
  if (calendar_color === null) return actionFailed(COLOR_INVALID);
  const visibility = formData.getAll("visibility");
  if (visibility.length !== 1 || (visibility[0] !== "public" && visibility[0] !== "staff_only")) {
    return actionFailed("Choose Public or Staff only before adding this service.");
  }

  const next = await nextStudioSortOrder(studioId);
  if (!next.ok) return actionFailed(next.error);
  const sort_order = next.value;

  const supabase = await createClient();
  const base = {
    studio_id: studioId,
    name,
    description: nullable(formData.get("description")),
    default_duration_minutes: duration,
    price_cents: parsePriceCents(formData.get("price_dollars")),
    modality,
    sort_order,
    active: visibility[0] === "public",
    staff_booking: visibility[0] === "staff_only" ? "enabled" : null,
    pre_care_instructions: nullable(formData.get("pre_care_instructions")),
  };
  let { error } = await supabase.from("services").insert({ ...base, calendar_color });
  if (error && isMissingColumnError(error, "calendar_color")) {
    ({ error } = await supabase.from("services").insert(base));
  }
  if (error) return actionFailed(userFacingDbFailure("add the service", error, "add_service_failed"));
  revalidatePath("/settings/services");
  revalidatePath("/calendar");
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
  const changes = formData.getAll("active");
  if (!id || changes.length !== 1) return actionFailed("Reload the page and try again.");
  const change = changes[0];
  const supabase = await createClient();
  if (change === "archive" || change === "restore") {
    const archive = change === "archive";
    const { data, error } = await supabase
      .from("services")
      .update({ staff_booking: archive ? "archived" : "enabled", updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("studio_id", studioId)
      .eq("active", false)
      .eq("staff_booking", archive ? "enabled" : "archived")
      .select("id")
      .maybeSingle();
    if (error) return actionFailed(userFacingDbFailure("change staff booking", error, "staff_booking_failed"));
    if (!data) return actionFailed("This service has changed. Reload the page and try again.");
  } else if (change === "true") {
    const { error } = await supabase.rpc("show_studio_service", {
      p_studio_id: studioId,
      p_service_id: id,
    });
    if (error) return actionFailed(userFacingDbFailure("show the service", error, "show_service_failed"));
  } else if (change === "false") {
    const { error } = await supabase
      .from("services")
      .update({ active: false, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("studio_id", studioId);
    if (error) return actionFailed(userFacingDbFailure("hide the service", error, "hide_service_failed"));
  } else {
    return actionFailed("Reload the page and try again.");
  }
  revalidatePath("/settings/services");
  revalidatePath("/calendar");
  return ACTION_OK;
}
