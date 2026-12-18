"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { ISSUED_QUESTIONNAIRE, questionnaireForRow } from "@/lib/intake/questionnaire";
import { buildIntakeForm } from "@/lib/intake/intake-form";
import { definitionOf, editableForm, onlyStudioQuestionsChanged, type EditableForm } from "@/lib/intake/intake-form-edit";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { intakeCustomizationFor } from "./rollout";

export type PublishResult = { version: number; error?: undefined } | { error: string; version?: undefined };

export async function publishIntakeForm(
  form: EditableForm,
  expectedVersion: number,
  action: "publish" | "restore_defaults",
): Promise<PublishResult> {
  const { studio, practitioner } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner" || !practitioner.active) {
    return { error: "Only an active studio owner can change the intake form." };
  }
  if (!Number.isInteger(expectedVersion) || expectedVersion < 0 || (action !== "publish" && action !== "restore_defaults")) {
    return { error: "Refresh the page and try again." };
  }
  const base = questionnaireForRow(ISSUED_QUESTIONNAIRE).steps;
  let definition;
  try {
    definition = definitionOf(form, ISSUED_QUESTIONNAIRE.catalogue_version, `form_${randomUUID()}`, base);
  } catch {
    definition = null;
  }
  if (!definition || !buildIntakeForm(definition, base)) {
    return { error: "Check each question has wording of 1 to 200 characters, and no more than 12 of your own questions." };
  }
  if (!onlyStudioQuestionsChanged(form, editableForm(null, base)) && !(await intakeCustomizationFor(studio.id))) {
    const { data: published, error: readError } = await createAdminClient()
      .from("studio_intake_form_versions")
      .select("definition")
      .eq("studio_id", studio.id)
      .order("version_number", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (readError || !published || !onlyStudioQuestionsChanged(form, editableForm(published.definition, base))) {
      return { error: "Changing standard questions is not available for this studio yet." };
    }
  }

  const { data, error } = await createAdminClient().rpc("publish_studio_intake_form", {
    p_studio: studio.id,
    p_actor: practitioner.id,
    p_expected_version: expectedVersion,
    p_definition: definition,
    p_action: action,
  });
  if (error?.code === "40001") return { error: "Someone updated this form. Refresh to see the latest version." };
  if (error || typeof data !== "number") return { error: "Couldn’t publish the form. Please try again." };

  revalidatePath("/settings/forms/intake-preview");
  return { version: data };
}
