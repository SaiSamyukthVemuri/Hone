"use server";

import { getClientPersonalNotes } from "@/lib/clients/personal-notes-queries";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { userFacingDbFailure } from "@/lib/logging/user-facing-db-failure";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

const MAX_NOTE_LENGTH = 20000;

export type PersonalNotesActionResult =
  | { ok: true; revision: string }
  | { ok: false; error: string };

function readText(value: FormDataEntryValue | null): string {
  return typeof value === "string" ? value : "";
}

export async function updateClientPersonalNotesAction(
  formData: FormData,
): Promise<PersonalNotesActionResult> {
  const clientIdRaw = formData.get("client_id");
  const clientId =
    typeof clientIdRaw === "string" ? clientIdRaw.trim() : "";
  if (!clientId) return { ok: false, error: "Missing client id." };

  const personalNotes = readText(formData.get("personal_notes"));
  // Constraint: the editor mounts private_warnings only while open, so an absent field means unchanged, never clear.
  const privateWarningsField = formData.get("private_warnings");
  const privateWarnings =
    privateWarningsField === null ? null : readText(privateWarningsField);

  if (personalNotes.length > MAX_NOTE_LENGTH) {
    return {
      ok: false,
      error: `Personal notes must be ${MAX_NOTE_LENGTH} characters or fewer.`,
    };
  }
  if (privateWarnings !== null && privateWarnings.length > MAX_NOTE_LENGTH) {
    return {
      ok: false,
      error: `Private warnings must be ${MAX_NOTE_LENGTH} characters or fewer.`,
    };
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
    return { ok: false, error: userFacingDbFailure("check the client", clientErr, "personal_notes_client_lookup_failed") };
  }
  if (!client) return { ok: false, error: "Client not found." };

  const revision = readText(formData.get("notes_revision"));
  const conflict = { ok: false, error: "The saved notes changed. Keep this tab open and review the client in another tab before saving." } as const;
  const fields = {
    personal_notes: personalNotes,
    ...(privateWarnings === null ? {} : { private_warnings: privateWarnings }),
    updated_by_practitioner_id: practitioner.id,
  };
  // Constraint: a read before a retry cannot exclude another writer before the update.
  const notes = supabase.from("client_personal_notes");
  const write = revision
    ? notes.update(fields).eq("studio_id", studio.id).eq("client_id", clientId).eq("updated_at", revision)
    : notes.insert({ ...fields, client_id: clientId, studio_id: studio.id });
  const { data: saved, error } = await write.select("updated_at").maybeSingle();
  if (error?.code === "23505" || (!error && !saved)) return conflict;
  if (error) {
    return { ok: false, error: userFacingDbFailure("save the notes", error, "personal_notes_save_failed") };
  }

  if (!saved?.updated_at) return conflict;
  revalidatePath(`/clients/${clientId}`);
  return { ok: true, revision: saved.updated_at };
}

type NoteSnapshot = { personal_notes: string; private_warnings: string | null };

export async function checkClientPersonalNotesAction(
  scope: { studioId: string; practitionerId: string; clientId: string },
  sent: NoteSnapshot,
  before: NoteSnapshot,
): Promise<{ matched: string } | "unchanged" | "conflict" | "unavailable"> {
  const { studio, practitioner } = await getCurrentPractitionerWithStudio();
  if (scope.studioId !== studio.id || scope.practitionerId !== practitioner.id) return "unavailable";
  let current;
  try {
    current = await getClientPersonalNotes(studio.id, scope.clientId);
  } catch (error) {
    if (!(error instanceof Error && error.message.startsWith("Failed to load client personal notes:"))) throw error;
    return "unavailable";
  }
  const lines = (text: string) => text.replace(/\r\n/g, "\n");
  const matches = (snapshot: NoteSnapshot) =>
    lines(snapshot.personal_notes) === lines(current?.personal_notes ?? "") &&
    (sent.private_warnings === null || lines(snapshot.private_warnings ?? "") === lines(current?.private_warnings ?? ""));
  if (current && matches(sent)) return { matched: current.updated_at };
  return matches(before) ? "unchanged" : "conflict";
}
