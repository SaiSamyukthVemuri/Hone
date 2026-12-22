import "server-only";
import { createHash } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin-server";
import type { PortalSession } from "./session";

export const PHOTO_BUCKET = "client-identification-photos";
// Security: Independent of the retired treatment-image portrait switch.
export function profilePhotoEnabled() {
  return process.env.HONE_PORTAL_ID_PHOTO_ENABLED === "true";
}

export type PhotoState = {
  version?: string;
  wording?: string;
  hash?: string;
  withdraw: boolean;
  path?: string | null;
  ok?: boolean;
};

export function photoScope(session: PortalSession) {
  return createHash("sha256").update(session.id).digest("hex");
}

export function validPhotoPath(path: string, studio: string, client: string) {
  return path.startsWith(`${studio}/${client}/`) &&
    /^[a-f0-9-]{36}\/[a-f0-9-]{36}\/[a-f0-9-]{36}\.webp$/.test(path);
}

export async function photoCommand(session: PortalSession, command: "read" | "reserve" | "commit" | "withdraw",
  args?: { p_version: string; p_hash: string; p_path?: string; p_bytes?: number }): Promise<PhotoState | null> {
  if (!profilePhotoEnabled()) return null;
  const { data, error } = await createAdminClient().rpc("portal_identification_photo", {
    p_session: session.id, p_studio: session.studioId, p_client: session.clientId,
    p_operation: command, ...args,
  });
  if (error || !data || (data.path && !validPhotoPath(data.path, session.studioId, session.clientId))) return null;
  return data;
}

export async function photoResponse(path?: string | null) {
  const headers = { "Cache-Control": "private, no-store", "Content-Type": "image/webp", "X-Content-Type-Options": "nosniff" };
  if (path && profilePhotoEnabled()) {
    const { data, error } = await createAdminClient().storage.from(PHOTO_BUCKET).download(path);
    if (!error && data) return new Response(data, { headers });
  }
  return new Response(null, { status: 404, headers });
}

export async function drainProfilePhotos() {
  const db = createAdminClient();
  const { data, error } = await db.rpc("pending_client_id_photo_object_deletions", { p_limit: 10 });
  if (error || !data) return { ok: false };
  let deleted = 0;
  let failed = 0;
  for (const { storage_path: path } of data) {
    const { error: deletion } = await db.storage.from(PHOTO_BUCKET).remove([path]);
    if (deletion) {
      failed += 1;
      continue;
    }
    const ack = await db.rpc("ack_client_id_photo_object_deletion", { p_storage_path: path });
    if (ack.error || ack.data !== true) failed += 1;
    else deleted += 1;
  }
  return { ok: failed === 0, deleted, failed };
}
