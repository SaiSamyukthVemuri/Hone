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

const PHOTO_DRAIN_PAGE = 10;
// Constraint: pending_client_id_photo_object_deletions never lists more than 100 paths.
const PHOTO_DRAIN_LIST_MAX = 100;
const PHOTO_DRAIN_BUDGET_MS = 40_000;
// Constraint: ten at a time, so all 100 listed files can use this whole limit and still end inside the budget.
const PHOTO_DRAIN_STEP_MS = 3_000;

async function withinStep<T>(work: PromiseLike<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), PHOTO_DRAIN_STEP_MS);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

async function deletePhotoObject(db: ReturnType<typeof createAdminClient>, path: string): Promise<boolean> {
  try {
    const { error } = await db.storage.from(PHOTO_BUCKET).remove([path]);
    if (error) return false;
    const ack = await db.rpc("ack_client_id_photo_object_deletion", { p_storage_path: path });
    return !ack.error && ack.data === true;
  } catch {
    return false;
  }
}

export async function drainProfilePhotos(
  { pages = Infinity }: { pages?: number } = {},
): Promise<{ ok: boolean; deleted?: number; failed?: number; stoppedEarly?: true }> {
  const db = createAdminClient();
  const stopAt = Date.now() + PHOTO_DRAIN_BUDGET_MS;
  const tried = new Set<string>();
  let deleted = 0;
  let failed = 0;
  for (let page = 0; page < pages; page += 1) {
    // Constraint: the queue lists oldest first, so ask past the files that already failed in this run.
    const limit = Math.min(PHOTO_DRAIN_LIST_MAX, failed + PHOTO_DRAIN_PAGE);
    const listed = await withinStep(db.rpc("pending_client_id_photo_object_deletions", { p_limit: limit }));
    if (!listed || listed.error || !listed.data) return page === 0 ? { ok: false } : { ok: false, deleted, failed };
    const rows = listed.data as { storage_path: string }[];
    const fresh = rows.map((row) => row.storage_path).filter((path) => !tried.has(path));
    if (fresh.length === 0) break;
    if (Date.now() >= stopAt) {
      console.error(JSON.stringify({ event: "profile_photo_deletion_budget_spent", deleted, failed }));
      return { ok: failed === 0, deleted, failed, stoppedEarly: true };
    }
    const batch = fresh.slice(0, PHOTO_DRAIN_PAGE);
    batch.forEach((path) => tried.add(path));
    const done = await Promise.all(batch.map((path) => withinStep(deletePhotoObject(db, path))));
    const removed = done.filter((ok) => ok === true).length;
    deleted += removed;
    failed += batch.length - removed;
    if (batch.length === fresh.length && rows.length < limit) break;
  }
  return { ok: failed === 0, deleted, failed };
}
