"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { dbErrorCode } from "@/lib/logging/error-class";
import { userFacingDbFailure } from "@/lib/logging/user-facing-db-failure";
import { ACTION_OK, actionFailed, type ActionResult } from "@/lib/actions/action-result";

// HON-48 A1. Owners choose which practitioners offer each service.
//
// The write goes through the existing service_role-only command
// set_service_practitioner_eligibility_locked (0150), which takes the studio
// lock and re-checks active owner + same-studio service and practitioner. Before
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
  if (chosen.length === 0) return actionFailed("Choose at least one practitioner for this service.");

  const supabase = await createClient();
  const [service, roster] = await Promise.all([
    supabase.from("services").select("id").eq("id", serviceId).eq("studio_id", studio.id).maybeSingle(),
    supabase.from("practitioners").select("id, role").eq("studio_id", studio.id).eq("active", true),
  ]);
  if (service.error) return actionFailed(userFacingDbFailure("load the service", service.error, "service_practitioners_service_read_failed"));
  if (roster.error) return actionFailed(userFacingDbFailure("load your practitioners", roster.error, "service_practitioners_roster_read_failed"));
  if (!service.data) return actionFailed("This service is no longer available. Reload the page and try again.");

  const active = new Map(((roster.data ?? []) as Array<{ id: string; role: string }>).map((p) => [p.id, p.role]));
  if (chosen.some((id) => !active.has(id))) {
    return actionFailed("One of those practitioners is no longer active in your studio. Reload the page and try again.");
  }
  const owners = [...active].filter(([, role]) => role === "owner").map(([id]) => id);
  if (owners.some((id) => !chosen.includes(id))) {
    return actionFailed("The studio owner offers every service, because online bookings are assigned to the owner.");
  }

  // Additions first, so the service is never left with nobody to offer it; then
  // the active practitioners who were not chosen. Inactive practitioners' rows
  // are left as they are. Both writes are idempotent.
  const writes: Array<[string, boolean]> = [
    ...chosen.map((id): [string, boolean] => [id, true]),
    ...[...active.keys()].filter((id) => !chosen.includes(id)).map((id): [string, boolean] => [id, false]),
  ];
  const admin = createAdminClient();
  for (const [practitionerId, eligible] of writes) {
    const { data, error } = await admin.rpc("set_service_practitioner_eligibility_locked", {
      p_studio_id: studio.id,
      p_actor_practitioner_id: practitioner.id,
      p_service_id: serviceId,
      p_practitioner_id: practitionerId,
      p_eligible: eligible,
    });
    if (error || data !== "ok") {
      console.error(JSON.stringify({
        event: "service_practitioners_write_failed",
        code: error ? dbErrorCode(error) : typeof data === "string" ? data : "unknown",
        timestamp: new Date().toISOString(),
      }));
      revalidatePath("/settings/services");
      return actionFailed("Could not save who offers this service, and some changes may not have saved. Reload the page to check, then try again.");
    }
  }
  revalidatePath("/settings/services");
  revalidatePath("/calendar");
  return ACTION_OK;
}
