import "server-only";

import { sniffMediaType } from "@/lib/vendor/freshbos/file-storage";
import { sha256Hex } from "@/lib/practice-finance/receipt-capture";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { fileProblem, INSURANCE_BUCKET, LINK_SECONDS } from "./files";

const LOST = "The file didn't arrive in full. Please upload it again.";

// Security: called only with the path the database gave for an upload it just started.
export async function uploadLink(startedPath: string): Promise<{ url: string } | "arrived" | null> {
  const { data, error } = await createAdminClient().storage.from(INSURANCE_BUCKET).createSignedUploadUrl(startedPath);
  if (error) return /exist|duplicate/i.test(error.message) ? "arrived" : null;
  return data ? { url: data.signedUrl } : null;
}

// Security: called only after insurance_note_use allowed the opening and noted it for this person.
export async function openLink(checkedStudioId: string, notedDocumentId: string): Promise<string | null> {
  const { data, error } = await createAdminClient().storage.from(INSURANCE_BUCKET).createSignedUrl(`${checkedStudioId}/${notedDocumentId}`, LINK_SECONDS);
  return error || !data ? null : data.signedUrl;
}

// Security: the caller was checked for this studio; the path uses the checked ids only.
export async function finishUpload(checkedStudioId: string, documentId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const admin = createAdminClient();
  const { data, error } = await admin.storage.from(INSURANCE_BUCKET).download(`${checkedStudioId}/${documentId}`);
  if (error || !data) return { ok: false, error: LOST };
  const bytes = new Uint8Array(await data.arrayBuffer());
  const type = sniffMediaType(bytes);
  const problem = fileProblem({ size: bytes.byteLength, type: type ?? "" });
  if (problem || !type) return { ok: false, error: problem ?? LOST };
  const saved = await admin.rpc("insurance_document_ready", { p_studio_id: checkedStudioId, p_id: documentId, p_media_type: type, p_size: bytes.byteLength, p_sha256: await sha256Hex(bytes) });
  return saved.error || saved.data !== "saved" ? { ok: false, error: LOST } : { ok: true };
}
