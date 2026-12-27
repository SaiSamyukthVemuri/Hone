"use server";

import { revalidatePath } from "next/cache";
import { ACTION_OK, GENERIC_SAVE_FAILURE, actionFailed, type ActionResult } from "@/lib/actions/action-result";
import { dbErrorCode } from "@/lib/logging/error-class";
import { createClient } from "@/lib/supabase/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

export async function setSeparateChartsAction(formData: FormData): Promise<ActionResult> {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") return actionFailed("Only studio owners can change how visits are charted.");
  const raw = formData.get("separate_charts");
  if (raw !== "true" && raw !== "false") return actionFailed(GENERIC_SAVE_FAILURE);
  if (typeof studio.separate_chart_per_treatment !== "boolean") {
    return actionFailed("Separate charts are not available yet. Nothing was changed.");
  }
  const db = await createClient();
  const { data, error } = await db
    .from("studios")
    .update({ separate_chart_per_treatment: raw === "true" })
    .eq("id", studio.id)
    .select("id");
  if (error || data?.length !== 1) {
    console.error(JSON.stringify({ event: "separate_charts_update_failed", code: error ? dbErrorCode(error) : "no_row" }));
    return actionFailed(GENERIC_SAVE_FAILURE);
  }
  revalidatePath("/settings/studio/details");
  return ACTION_OK;
}
