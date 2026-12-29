"use server";

import { submissionId, SUBMISSION_CONFLICT, SUBMISSION_REQUIRED } from "@/lib/actions/submission";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import type {
  ClientClinicalNote,
  ClinicalNoteKind,
} from "@/lib/types/database";
import { safeLog } from "@/lib/logging/safe-log";
import { dbErrorCode } from "@/lib/logging/error-class";

const MAX_BODY_LENGTH = 20000;
const MAX_AREAS = 40;
const MAX_AREA_LENGTH = 120;
const VALID_KINDS: ReadonlyArray<ClinicalNoteKind> = [
  "consultation",
  "skin_hair_analysis",
];

function authorNameOf(practitioner: { display_name: string | null }): string | null {
  return practitioner.display_name?.trim() || null;
}

const UNIQUE_VIOLATION = "23505";

export type ClinicalNoteActionResult =
  | { ok: true; note: ClientClinicalNote; author_name: string | null }
  | { ok: false; code: "invalid" | "not_found" | "stale_revision" | "draft_ended" | "error"; error: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function readUuidOrNull(value: unknown): string | null {
  return typeof value === "string" && UUID_RE.test(value.trim()) ? value.trim().toLowerCase() : null;
}

function readKind(value: FormDataEntryValue | null): ClinicalNoteKind | null {
  return typeof value === "string" && VALID_KINDS.includes(value as ClinicalNoteKind)
    ? (value as ClinicalNoteKind)
    : null;
}

function readBody(value: FormDataEntryValue | null): string {
  return typeof value === "string" ? value : "";
}

function readOccurredAt(
  value: FormDataEntryValue | null,
): { ok: true; value: string | null } | { ok: false } {
  if (value == null || value === "") return { ok: true, value: null };
  if (typeof value !== "string") return { ok: false };
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return { ok: false };
  return { ok: true, value };
}

function readAreas(value: FormDataEntryValue | null): string[] | null {
  if (value == null || value === "") return [];
  if (typeof value !== "string") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const areas: string[] = [];
  for (const item of parsed) {
    if (typeof item !== "string") return null;
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (trimmed.length > MAX_AREA_LENGTH) return null;
    if (!areas.includes(trimmed)) areas.push(trimmed);
  }
  return areas.length > MAX_AREAS ? null : areas;
}

const SELECT_COLS =
  "id, client_id, studio_id, practitioner_id, kind, body, areas, occurred_at, supersedes_note_id, created_at";

const SAVE_FAILED_COPY =
  "We couldn't save this clinical note. Please try again.";
const VERIFY_FAILED_COPY =
  "Saved note could not be confirmed. Please reload and check before re-entering.";
const SAVE_UNAVAILABLE_COPY =
  "Saving is temporarily unavailable. Your text is still here; please reload and try again.";
const DRAFT_ENDED_COPY =
  "This note was already saved from another window. Your text is still here; reload to see the saved note.";
const DRAFT_ENDED_CODE = "HN131";
const MISSING_COMMAND_CODES = ["PGRST202", "42883"];
const CLIENT_LOOKUP_FAILED_COPY =
  "We couldn't open this client's record. Please reload and try again.";

function logNoteFailure(
  event: string,
  detail: {
    code?: string;
    kind: ClinicalNoteKind;
    clientId: string;
    studioId: string;
    practitionerId: string;
    isRevision: boolean;
  },
): void {
  try {
    safeLog.error(
      JSON.stringify({ event, ...detail, timestamp: new Date().toISOString() }),
    );
  } catch {
    safeLog.error(event, detail.code ?? "unknown");
  }
}

async function insertClinicalNote(formData: FormData, params: {
  clientId: string;
  kind: ClinicalNoteKind;
  body: string;
  areas: string[];
  occurredAt: string | null;
  supersedesNoteId: string | null;
  draftGeneration?: string | null;
}): Promise<ClinicalNoteActionResult> {
  const { clientId, kind, body, areas, occurredAt, supersedesNoteId } = params;
  const draftGeneration = readUuidOrNull(params.draftGeneration ?? null);

  if (readBody(body).trim().length === 0) {
    return { ok: false, code: "invalid", error: "Note text is required." };
  }
  if (body.length > MAX_BODY_LENGTH) {
    return {
      ok: false,
      code: "invalid",
      error: `Note must be ${MAX_BODY_LENGTH} characters or fewer.`,
    };
  }

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  const key = submissionId(formData, supersedesNoteId ? "revise-clinical-note" : "add-clinical-note", studio.id, practitioner.id);
  if (!key) return { ...SUBMISSION_REQUIRED, code: "invalid" };
  const supabase = await createClient();

  const { data: client, error: clientErr } = await supabase
    .from("clients")
    .select("id")
    .eq("id", clientId)
    .eq("studio_id", studio.id)
    .maybeSingle();
  if (clientErr) {
    logNoteFailure("clinical_note_client_lookup_failed", {
      code: dbErrorCode(clientErr),
      kind,
      clientId,
      studioId: studio.id,
      practitionerId: practitioner.id,
      isRevision: supersedesNoteId !== null,
    });
    return { ok: false, code: "error", error: CLIENT_LOOKUP_FAILED_COPY };
  }
  if (!client) return { ok: false, code: "not_found", error: "Client not found." };

  const { data: insertedId, error } = await supabase.rpc("add_client_clinical_note", {
    p_client_id: clientId,
    p_kind: kind,
    p_body: body,
    p_areas: areas,
    p_occurred_at: occurredAt,
    p_supersedes_note_id: supersedesNoteId,
    p_generation: draftGeneration,
    p_submission_id: key,
  });
  const inserted = typeof insertedId === "string" ? { id: insertedId } : null;

  if (error) {
    if (error.code === "HN409") return { ...SUBMISSION_CONFLICT, code: "invalid" };
    if (error.code === DRAFT_ENDED_CODE) {
      return { ok: false, code: "draft_ended", error: DRAFT_ENDED_COPY };
    }
    if (error.code && MISSING_COMMAND_CODES.includes(error.code)) {
      logNoteFailure("clinical_note_command_missing", {
        code: error.code === "42883" ? "42883" : "PGRST202",
        kind,
        clientId,
        studioId: studio.id,
        practitionerId: practitioner.id,
        isRevision: supersedesNoteId !== null,
      });
      return { ok: false, code: "error", error: SAVE_UNAVAILABLE_COPY };
    }
    if (error.code === UNIQUE_VIOLATION && supersedesNoteId) {
      return {
        ok: false,
        code: "stale_revision",
        error:
          "This note was already revised elsewhere. Reload to see the latest version before revising again.",
      };
    }
    logNoteFailure("clinical_note_insert_failed", {
      code: dbErrorCode(error),
      kind,
      clientId,
      studioId: studio.id,
      practitionerId: practitioner.id,
      isRevision: supersedesNoteId !== null,
    });
    return { ok: false, code: "error", error: SAVE_FAILED_COPY };
  }
  if (!inserted?.id) {
    return { ok: false, code: "error", error: "Save did not return a stored note." };
  }

  const { data: verified, error: verifyErr } = await supabase
    .from("client_clinical_notes")
    .select(SELECT_COLS)
    .eq("id", inserted.id)
    .maybeSingle();
  if (verifyErr) {
    logNoteFailure("clinical_note_readback_failed", {
      code: dbErrorCode(verifyErr),
      kind,
      clientId,
      studioId: studio.id,
      practitionerId: practitioner.id,
      isRevision: supersedesNoteId !== null,
    });
    return { ok: false, code: "error", error: VERIFY_FAILED_COPY };
  }
  const row = verified as ClientClinicalNote | null;
  if (
    !row ||
    row.client_id !== clientId ||
    row.kind !== kind ||
    row.body !== body ||
    (supersedesNoteId !== null && row.supersedes_note_id !== supersedesNoteId)
  ) {
    return {
      ok: false,
      code: "error",
      error: VERIFY_FAILED_COPY,
    };
  }

  revalidatePath(`/clients/${clientId}`);
  return { ok: true, note: row, author_name: authorNameOf(practitioner) };
}

export async function addClinicalNoteAction(
  formData: FormData,
): Promise<ClinicalNoteActionResult> {
  const clientIdRaw = formData.get("client_id");
  const clientId = typeof clientIdRaw === "string" ? clientIdRaw.trim() : "";
  if (!clientId) return { ok: false, code: "invalid", error: "Missing client id." };

  const kind = readKind(formData.get("kind"));
  if (!kind) return { ok: false, code: "invalid", error: "Unknown note type." };

  const areas = readAreas(formData.get("areas"));
  if (areas === null) {
    return { ok: false, code: "invalid", error: "Invalid treatment-area tags." };
  }

  const occurredAt = readOccurredAt(formData.get("occurred_at"));
  if (!occurredAt.ok) {
    return { ok: false, code: "invalid", error: "Invalid note date." };
  }

  return insertClinicalNote(formData, {
    clientId,
    kind,
    body: readBody(formData.get("body")),
    areas: kind === "skin_hair_analysis" ? areas : [],
    occurredAt: occurredAt.value,
    supersedesNoteId: null,
    draftGeneration: readUuidOrNull(formData.get("draft_generation")),
  });
}

export async function reviseClinicalNoteAction(
  formData: FormData,
): Promise<ClinicalNoteActionResult> {
  const clientIdRaw = formData.get("client_id");
  const clientId = typeof clientIdRaw === "string" ? clientIdRaw.trim() : "";
  if (!clientId) return { ok: false, code: "invalid", error: "Missing client id." };

  const kind = readKind(formData.get("kind"));
  if (!kind) return { ok: false, code: "invalid", error: "Unknown note type." };

  const supersedesRaw = formData.get("supersedes_note_id");
  const supersedesNoteId =
    typeof supersedesRaw === "string" ? supersedesRaw.trim() : "";
  if (!supersedesNoteId) {
    return { ok: false, code: "invalid", error: "Missing the note being revised." };
  }

  const areas = readAreas(formData.get("areas"));
  if (areas === null) {
    return { ok: false, code: "invalid", error: "Invalid treatment-area tags." };
  }

  const occurredAt = readOccurredAt(formData.get("occurred_at"));
  if (!occurredAt.ok) {
    return { ok: false, code: "invalid", error: "Invalid note date." };
  }

  return insertClinicalNote(formData, {
    clientId,
    kind,
    body: readBody(formData.get("body")),
    areas: kind === "skin_hair_analysis" ? areas : [],
    occurredAt: occurredAt.value,
    supersedesNoteId,
    draftGeneration: readUuidOrNull(formData.get("draft_generation")),
  });
}
