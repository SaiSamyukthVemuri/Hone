"use server";

import { matchesSubmission, submissionId, SUBMISSION_CONFLICT, SUBMISSION_REQUIRED } from "@/lib/actions/submission";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import type { ClientPinnedNote } from "@/lib/types/database";
import { ACTION_OK, actionFailed, type ActionResult, type DataResult } from "@/lib/actions/action-result";
import { userFacingDbFailure } from "@/lib/logging/user-facing-db-failure";

const MAX_PINNED_NOTE_LENGTH = 200;

export type SavedPinnedNote = Pick<ClientPinnedNote, "id" | "text" | "created_by_practitioner_id">;

function trimmedString(value: FormDataEntryValue | null): string {
  return typeof value === "string" ? value.trim() : "";
}

export async function addClientPinnedNoteAction(
  formData: FormData,
): Promise<DataResult<SavedPinnedNote>> {
  const clientId = trimmedString(formData.get("client_id"));
  const text = trimmedString(formData.get("text"));
  if (!clientId) return actionFailed("That client could not be found. Reload the page and try again.");
  if (!text) return actionFailed("Write the note, then save it again.");
  if (text.length > MAX_PINNED_NOTE_LENGTH) {
    return actionFailed(`Shorten the note to ${MAX_PINNED_NOTE_LENGTH} characters or fewer, then save it again.`);
  }

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();

  const supabase = await createClient();
  const { data: client, error: clientErr } = await supabase
    .from("clients")
    .select("id")
    .eq("id", clientId)
    .eq("studio_id", studio.id)
    .maybeSingle();
  if (clientErr) return actionFailed(userFacingDbFailure("load the client", clientErr, "pinned_note_load_client_failed"));
  if (!client) return actionFailed("That client could not be found. Reload the page and try again.");

  const id = submissionId(formData, "pinned-note", studio.id, practitioner.id);
  if (!id) return SUBMISSION_REQUIRED;
  const { data: saved, error } = await supabase
    .from("client_pinned_notes")
    .insert({
      id,
      client_id: clientId,
      studio_id: studio.id,
      text,
      created_by_practitioner_id: practitioner.id,
    })
    .select("id, text, created_by_practitioner_id")
    .single();
  if (error?.code === "23505") {
    const { data: existing, error: lookupError } = await supabase.from("client_pinned_notes")
      .select("id, text, created_by_practitioner_id").eq("id", id).eq("studio_id", studio.id)
      .eq("client_id", clientId).eq("created_by_practitioner_id", practitioner.id).maybeSingle();
    if (!lookupError && existing && !matchesSubmission(existing, { text })) return SUBMISSION_CONFLICT;
    if (!lookupError && existing) return { ok: true, data: existing };
  }
  if (error || !saved) return actionFailed(userFacingDbFailure("pin the note", error, "pin_client_note_failed"));

  revalidatePath(`/clients/${clientId}`);
  revalidatePath("/dashboard");
  return { ok: true, data: { id: saved.id, text: saved.text, created_by_practitioner_id: saved.created_by_practitioner_id } };
}

export async function editClientPinnedNoteAction(
  formData: FormData,
): Promise<DataResult<SavedPinnedNote>> {
  const noteId = trimmedString(formData.get("note_id"));
  const clientId = trimmedString(formData.get("client_id"));
  const text = trimmedString(formData.get("text"));
  const originalText = trimmedString(formData.get("original_text"));
  if (!noteId) return actionFailed("That note could not be found. Reload the page and try again.");
  if (!clientId) return actionFailed("That client could not be found. Reload the page and try again.");
  if (!originalText) return actionFailed("That note could not be checked against the latest version. Reload the page and try again.");
  if (!text) return actionFailed("Write the note, then save it again.");
  if (text.length > MAX_PINNED_NOTE_LENGTH) {
    return actionFailed(`Shorten the note to ${MAX_PINNED_NOTE_LENGTH} characters or fewer, then save it again.`);
  }

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();

  const admin = createAdminClient();
  let update = admin
    .from("client_pinned_notes")
    .update({ text })
    .eq("id", noteId)
    .eq("studio_id", studio.id)
    .eq("client_id", clientId)
    .eq("text", originalText);
  if (practitioner.role !== "owner") {
    update = update.eq("created_by_practitioner_id", practitioner.id);
  }
  const { data, error } = await update.select("id, text, created_by_practitioner_id").maybeSingle();
  if (error) return actionFailed("Could not update the note. Try again, and contact support if it keeps happening.");
  if (!data) {
    return actionFailed("That note changed or is no longer available. Reload the page and try again.");
  }

  revalidatePath(`/clients/${clientId}`);
  revalidatePath("/dashboard");
  return { ok: true, data: { id: data.id, text: data.text, created_by_practitioner_id: data.created_by_practitioner_id } };
}

export async function removeClientPinnedNoteAction(
  formData: FormData,
): Promise<ActionResult> {
  const noteId = trimmedString(formData.get("note_id"));
  const clientId = trimmedString(formData.get("client_id"));
  if (!noteId) return actionFailed("That note could not be found. Reload the page and try again.");
  if (!clientId) return actionFailed("That client could not be found. Reload the page and try again.");

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return actionFailed("Only the studio owner can remove a pinned note.");
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("client_pinned_notes")
    .delete()
    .eq("id", noteId)
    .eq("studio_id", studio.id)
    .eq("client_id", clientId);
  if (error) return actionFailed(userFacingDbFailure("remove the note", error, "remove_client_note_failed"));

  revalidatePath(`/clients/${clientId}`);
  revalidatePath("/dashboard");
  return ACTION_OK;
}
