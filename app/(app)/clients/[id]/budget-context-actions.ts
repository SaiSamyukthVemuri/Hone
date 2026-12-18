"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { userFacingDbFailure } from "@/lib/logging/user-facing-db-failure";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import {
  MAX_BUDGET_NOTE_LENGTH,
  parseClientBudgetLevel,
} from "@/lib/budget/levels";

export type BudgetContextActionResult =
  | { ok: true }
  | { ok: false; error: string };

function readText(value: FormDataEntryValue | null): string {
  return typeof value === "string" ? value : "";
}

export async function updateClientBudgetContextAction(
  formData: FormData,
): Promise<BudgetContextActionResult> {
  const clientIdRaw = formData.get("client_id");
  const clientId = typeof clientIdRaw === "string" ? clientIdRaw.trim() : "";
  if (!clientId) return { ok: false, error: "Missing client id." };

  const budgetNotes = readText(formData.get("budget_notes"));
  if (budgetNotes.length > MAX_BUDGET_NOTE_LENGTH) {
    return {
      ok: false,
      error: `Budget notes must be ${MAX_BUDGET_NOTE_LENGTH} characters or fewer.`,
    };
  }

  const levelRaw = formData.get("budget_level");
  const levelProvided =
    typeof levelRaw === "string" && levelRaw.trim().length > 0;
  const budgetLevel = parseClientBudgetLevel(levelRaw);
  if (levelProvided && budgetLevel == null) {
    return { ok: false, error: "Unrecognised budget level." };
  }

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  const supabase = await createClient();

  const { data: client, error: clientErr } = await supabase
    .from("clients")
    .select("id")
    .eq("id", clientId)
    .eq("studio_id", studio.id)
    .maybeSingle();
  if (clientErr) {
    return { ok: false, error: userFacingDbFailure("check the client", clientErr, "budget_context_client_lookup_failed") };
  }
  if (!client) return { ok: false, error: "Client not found." };

  const draftGenerationRaw = formData.get("draft_generation");
  const draftGeneration =
    typeof draftGenerationRaw === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(draftGenerationRaw.trim())
      ? draftGenerationRaw.trim().toLowerCase()
      : null;
  const { error } = await supabase.rpc("upsert_client_budget_context", {
    p_client_id: clientId,
    p_budget_level: budgetLevel,
    p_budget_notes: budgetNotes,
    p_generation: draftGeneration,
  });
  if (error) {
    if (error.code === "PGRST202" || error.code === "42883") {
      return { ok: false, error: "Saving is temporarily unavailable. Your text is still here; please reload and try again." };
    }
    return { ok: false, error: userFacingDbFailure("save the budget", error, "budget_context_save_failed") };
  }

  revalidatePath(`/clients/${clientId}`);
  return { ok: true };
}
