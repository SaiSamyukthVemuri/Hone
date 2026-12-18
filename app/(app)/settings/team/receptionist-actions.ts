"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { failureCode } from "@/lib/logging/error-class";
import { FRONT_DESK_NOT_ENABLED, FRONT_DESK_SEAT_LIMIT } from "@/lib/team-seats/errors";
import { ACTION_OK, actionFailed, type ActionResult } from "@/lib/actions/action-result";

export async function setReceptionistActiveAction(formData: FormData): Promise<ActionResult> {
  const id = formData.get("id");
  const active = formData.get("active");
  if (typeof id !== "string" || !id) return actionFailed("Reload the page and try again.");
  if (active !== "true" && active !== "false") return actionFailed("Reload the page and try again.");

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return actionFailed("Only the studio owner can manage the team.");
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("set_studio_receptionist_active", {
    p_studio_id: studio.id,
    p_owner_practitioner_id: practitioner.id,
    p_receptionist_id: id,
    p_active: active === "true",
  });
  if (error || (data !== "updated" && data !== "no_change")) {
    console.error(
      `team_action_db_error:set_receptionist_active:${failureCode(error, data)}`,
    );
    if (data === "not_found") return actionFailed("That front-desk member could not be found. Reload the page and try again.");
    if (data === "not_authorized") return actionFailed("Only the studio owner can manage the team.");
    const message = error?.message ?? "";
    if (data === "front_desk_off" || message.includes(FRONT_DESK_NOT_ENABLED)) redirect("/settings/team?seats=off");
    if (data === "seat_limit" || message.includes(FRONT_DESK_SEAT_LIMIT)) redirect("/settings/team?seats=full");
    if (error?.code === "23505") {
      return actionFailed("Another active front-desk member already uses this email.");
    }
    return actionFailed("Could not update this front-desk member. Try again, and contact support if it keeps happening.");
  }
  revalidatePath("/settings/team");
  return ACTION_OK;
}
