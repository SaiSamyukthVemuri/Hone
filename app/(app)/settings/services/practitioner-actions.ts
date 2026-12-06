"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { dbErrorCode } from "@/lib/logging/error-class";
import { userFacingDbFailure } from "@/lib/logging/user-facing-db-failure";
import { ACTION_OK, actionFailed, type ActionResult } from "@/lib/actions/action-result";
import { readAllPages } from "./service-practitioner-choices";

// HON-48 A1. Owners choose which practitioners offer each service.
//
// The write goes through the service_role-only command
// set_service_practitioners_locked (0418), which replaces the whole set in one
// transaction under the studio lock and re-checks every rule below. Before
// any service-role client exists, this action checks, from the signed-in
// session: the caller is the studio OWNER, the service is this studio's, and
// every chosen id is an ACTIVE practitioner of this studio.
//
// Every active OWNER stays eligible for every service: live public booking
// (create_public_appointment, 0170) assigns the studio's single active owner and
// refuses a service that owner is not eligible for, so removing the owner would
// change public booking. That stays out of scope until public booking chooses a
// practitioner.

const OWNER_ONLY_MESSAGE = "Only the studio owner can change services.";
const RELOAD = "Reload the page and try again.";
const NOT_SAVED = "Could not save who offers this service, so nothing was changed. Try again.";
const SERVICE_GONE = "This service is no longer available. Reload the page and try again.";
const PRACTITIONER_GONE = "One of those practitioners is no longer active in your studio. Reload the page and try again.";
const OWNER_REQUIRED = "The studio owner offers every service, because online bookings are assigned to the owner.";
const EMPTY = "Choose at least one practitioner for this service.";

// The command's closed refusal codes, as fixed copy. Anything else is the generic "nothing was changed".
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
    // Paged past max_rows like the settings loader; a truncated roster would refuse a valid choice.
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
  const owners = [...active].filter(([, role]) => role === "owner").map(([id]) => id);
  if (owners.some((id) => !chosen.includes(id))) {
    return actionFailed(OWNER_REQUIRED);
  }

  // 0418: ONE command replaces the whole set under the studio lock, so two concurrent saves serialize and the later one
  // wins with exactly its own set (per-practitioner writes could interleave into a set nobody submitted). It re-checks
  // every rule above under that lock.
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("set_service_practitioners_locked", {
    p_studio_id: studio.id,
    p_actor_practitioner_id: practitioner.id,
    p_service_id: serviceId,
    p_practitioner_ids: chosen,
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
