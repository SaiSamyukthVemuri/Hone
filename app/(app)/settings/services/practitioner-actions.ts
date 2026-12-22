"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { dbErrorCode } from "@/lib/logging/error-class";
import { userFacingDbFailure } from "@/lib/logging/user-facing-db-failure";
import { ACTION_OK, actionFailed, type ActionResult } from "@/lib/actions/action-result";
import { readAllPages } from "./service-practitioner-choices";

const OWNER_ONLY_MESSAGE = "Only the studio owner can change services.";
const RELOAD = "Reload the page and try again.";
const NOT_SAVED = "Could not save who offers this service, so nothing was changed. Try again.";
const SERVICE_GONE = "This service is no longer available. Reload the page and try again.";
const PRACTITIONER_GONE = "One of those practitioners is no longer active in your studio. Reload the page and try again.";
const OWNER_REQUIRED = "Keep every owner: online bookings may be assigned to an owner.";
const TEAM_CHANGED = "Your team changed since this page loaded, so nothing was saved. Reload the page and try again.";
const EMPTY = "Choose at least one practitioner for this service.";

function refusalCopy(code: unknown): string {
  switch (code) {
    case "not_authorized":
    case "studio_not_found":
      return OWNER_ONLY_MESSAGE;
    case "invalid_service":
      return SERVICE_GONE;
    case "invalid_practitioner":
      return PRACTITIONER_GONE;
    case "owner_required":
      return OWNER_REQUIRED;
    case "empty_selection":
      return EMPTY;
    case "team_changed":
      return TEAM_CHANGED;
    default:
      return NOT_SAVED;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function trimmed(value: FormDataEntryValue | null): string {
  return typeof value === "string" ? value.trim() : "";
}

export async function setServicePractitionersAction(formData: FormData): Promise<ActionResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, error: OWNER_ONLY_MESSAGE };

  const serviceId = trimmed(formData.get("service_id"));
  const chosen = [...new Set(formData.getAll("practitioner_id").map(trimmed).filter(Boolean))];
  if (!UUID_RE.test(serviceId) || chosen.some((id) => !UUID_RE.test(id))) return actionFailed(RELOAD);
  if (chosen.length === 0) return actionFailed(EMPTY);

  const supabase = await createClient();
  const [service, roster] = await Promise.all([
    supabase.from("services").select("id").eq("id", serviceId).eq("studio_id", studio.id).maybeSingle(),
    readAllPages<{ id: string; role: string }>((from, to) => supabase
      .from("practitioners").select("id, role").eq("studio_id", studio.id).eq("active", true)
      .order("id").range(from, to)),
  ]);
  if (service.error) return actionFailed(userFacingDbFailure("load the service", service.error, "service_practitioners_service_read_failed"));
  if (roster.failure) return actionFailed(userFacingDbFailure("load your practitioners", roster.failure, "service_practitioners_roster_read_failed"));
  if (!service.data) return actionFailed(SERVICE_GONE);

  const active = new Map(roster.data.map((p) => [p.id, p.role]));
  if (chosen.some((id) => !active.has(id))) {
    return actionFailed(PRACTITIONER_GONE);
  }
  const shown = new Set(formData.getAll("shown_practitioner_id").map(trimmed));
  if ([...shown].some((id) => !UUID_RE.test(id))) return actionFailed(RELOAD);
  if ([...active.keys()].some((id) => !shown.has(id))) {
    return actionFailed(TEAM_CHANGED);
  }
  const owners = [...active].filter(([, role]) => role === "owner").map(([id]) => id);
  if (owners.some((id) => !chosen.includes(id))) {
    return actionFailed(OWNER_REQUIRED);
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("set_service_practitioners_locked", {
    p_studio_id: studio.id,
    p_actor_practitioner_id: practitioner.id,
    p_service_id: serviceId,
    p_practitioner_ids: chosen,
    p_shown_practitioner_ids: [...shown],
  });
  if (error || data !== "ok") {
    console.error(JSON.stringify({
      event: "service_practitioners_write_failed",
      code: error ? dbErrorCode(error) : typeof data === "string" ? data : "unknown",
      timestamp: new Date().toISOString(),
    }));
    return actionFailed(error ? NOT_SAVED : refusalCopy(data));
  }
  revalidatePath("/settings/services");
  revalidatePath("/calendar");
  return ACTION_OK;
}
