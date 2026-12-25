import "server-only";

import { sniffMediaType } from "@/lib/vendor/freshbos/file-storage";
import { sha256Hex } from "@/lib/practice-finance/receipt-capture";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { fileProblem, INSURANCE_BUCKET } from "./files";

const LOST = "The file didn't arrive in full. Please upload it again.";

// Security: the caller has already been checked for this studio; the path is built from the checked ids, never from the browser.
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
