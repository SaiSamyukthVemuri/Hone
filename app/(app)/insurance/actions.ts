"use server";

import { revalidatePath } from "next/cache";

import { command, insuranceStudio, refusal, type Outcome } from "@/lib/insurance/commands";
import { finishUpload } from "@/lib/insurance/documents";
import { fileProblem, INSURANCE_BUCKET } from "@/lib/insurance/files";
import { isDay, isUuid } from "@/lib/insurance/input";
import { CHECK_RESULT, DOCUMENT_KIND, INSURANCE_PATH, INSURANCE_SETTINGS_PATH, TREATMENT_ANSWER } from "@/lib/insurance/words";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

const INVALID = { ok: false as const, error: refusal("invalid") };
export type SaveKind = "payer" | "practitioner" | "case" | "authorization";
export type SaveInput = { id: string; revision: number | null; data: Record<string, unknown> };

export async function saveInsuranceSettingsAction(input: { revision: number | null; data: Record<string, unknown> }): Promise<Outcome> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, error: refusal("not_authorized") };
  const r = await command((db) => db.rpc("insurance_save", { p_studio_id: studio.id, p_kind: "settings", p_id: studio.id, p_revision: input.revision, p_data: input.data }));
  if (r.ok) revalidatePath("/", "layout");
  return r.ok ? { ok: true } : r;
}

export async function saveInsuranceAction(kind: SaveKind, input: SaveInput): Promise<Outcome> {
  const studio = await insuranceStudio(await getCurrentPractitionerWithStudio(), kind === "payer" || kind === "practitioner" ? "owner" : "any");
  if ("error" in studio) return { ok: false, error: studio.error };
  if (!isUuid(input?.id) || !["payer", "practitioner", "case", "authorization"].includes(kind)) return INVALID;
  const r = await command((db) => db.rpc("insurance_save", { p_studio_id: studio.id, p_kind: kind, p_id: input.id, p_revision: input.revision, p_data: input.data }));
  if (r.ok) revalidatePath(kind === "case" || kind === "authorization" ? "/clients/[id]" : INSURANCE_SETTINGS_PATH, "page");
  return r.ok ? { ok: true } : r;
}

export type CheckInput = { cases: string[]; request: string; result: string; treatment: string; checkedAt: string; nextOn: string; details: Record<string, string> };
export async function recordChecksAction(input: CheckInput): Promise<Outcome<{ saved: number }>> {
  const studio = await insuranceStudio(await getCurrentPractitionerWithStudio(), "any");
  if ("error" in studio) return { ok: false, error: studio.error };
  const at = new Date(input.checkedAt);
  if (!isUuid(input.request) || !(input.result in CHECK_RESULT) || !(input.treatment in TREATMENT_ANSWER) || Number.isNaN(at.getTime()) || (input.nextOn !== "" && !isDay(input.nextOn))
      || input.cases.length === 0 || input.cases.length > 100 || !input.cases.every(isUuid)) return INVALID;
  if (input.result === "verified" && !input.details.source) return { ok: false, error: "Say where the answer came from, like the insurer's phone line or website." };
  let saved = 0;
  // Constraint: the database joins this id with the case and the answers, so a retry records nothing twice.
  for (const id of new Set(input.cases)) {
    const r = await command((db) => db.rpc("insurance_record_check", { p_studio_id: studio.id, p_case_id: id, p_request_id: input.request, p_data: { result: input.result, treatment: input.treatment, checked_at: at.toISOString(), next_check_on: input.nextOn, details: input.details } }));
    if (!r.ok) return { ok: false, error: saved > 0 ? `${saved} saved. ${r.error}` : r.error };
    saved += 1;
  }
  revalidatePath(INSURANCE_PATH);
  revalidatePath("/clients/[id]", "page");
  return { ok: true, saved };
}

export async function setVisitInsuranceAction(input: { visit: string; revision: number | null; data: Record<string, unknown> }): Promise<Outcome> {
  const studio = await insuranceStudio(await getCurrentPractitionerWithStudio(), "any");
  if ("error" in studio) return { ok: false, error: studio.error };
  if (!isUuid(input.visit)) return INVALID;
  const r = await command((db) => db.rpc("insurance_set_visit", { p_studio_id: studio.id, p_appointment_id: input.visit, p_revision: input.revision, p_data: input.data }));
  if (r.ok) revalidatePath("/calendar/[id]", "page");
  return r.ok ? { ok: true } : r;
}

export type DocumentInput = { id: string; client: string; caseId: string; approvalId: string; kind: string; fileName: string; type: string; size: number; expiresOn: string };
export async function startDocumentAction(input: DocumentInput): Promise<Outcome<{ url: string | null }>> {
  const studio = await insuranceStudio(await getCurrentPractitionerWithStudio(), "any");
  if ("error" in studio) return { ok: false, error: studio.error };
  const problem = fileProblem(input);
  if (problem) return { ok: false, error: problem };
  if (!isUuid(input.id) || !isUuid(input.client) || !(input.kind in DOCUMENT_KIND) || (input.expiresOn !== "" && !isDay(input.expiresOn))) return INVALID;
  const r = await command((db) => db.rpc("insurance_document_start", {
    p_studio_id: studio.id, p_id: input.id,
    p_data: { client_id: input.client, case_id: input.caseId, authorization_id: input.approvalId, kind: input.kind, file_name: input.fileName.slice(0, 200), media_type: input.type, size_bytes: input.size, expires_on: input.expiresOn },
  }), "started");
  if (!r.ok) return r;
  const supabase = await createClient();
  const { data, error } = await supabase.storage.from(INSURANCE_BUCKET).createSignedUploadUrl(String(r.row.path));
  // Constraint: a file that already arrived is not sent again; only the last step runs again.
  if (error && /exist|duplicate/i.test(error.message)) return { ok: true, url: null };
  return error || !data ? { ok: false, error: "The upload couldn't start. Please try again." } : { ok: true, url: data.signedUrl };
}
export async function finishDocumentAction(id: string): Promise<Outcome> {
  const studio = await insuranceStudio(await getCurrentPractitionerWithStudio(), "any");
  if ("error" in studio) return { ok: false, error: studio.error };
  if (!isUuid(id)) return INVALID;
  const r = await finishUpload(studio.id, id);
  if (r.ok) revalidatePath("/clients/[id]", "page");
  return r;
}
export async function removeDocumentAction(id: string, reason: string): Promise<Outcome> {
  const studio = await insuranceStudio(await getCurrentPractitionerWithStudio(), "owner");
  if ("error" in studio) return { ok: false, error: studio.error };
  if (!isUuid(id)) return INVALID;
  const r = await command((db) => db.rpc("insurance_document_remove", { p_studio_id: studio.id, p_id: id, p_reason: reason }));
  if (r.ok) revalidatePath("/clients/[id]", "page");
  return r.ok ? { ok: true } : r;
}
