import { clientPortraitEnabled } from "@/lib/images/portrait-policy";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { recordOpsAlert } from "@/lib/ops/alerts";
import {
  TREATMENT_IMAGES_BUCKET,
  TREATMENT_IMAGE_SIGNED_URL_TTL_SECONDS,
  validateTreatmentImagePath,
  buildTreatmentImageThumbPath,
} from "@/lib/images/treatment-images";
import { dbErrorCode } from "@/lib/logging/error-class";

export type SignedUrlResult = { ok: true; url: string } | { ok: false; error: string };

export const IMAGE_NOT_AVAILABLE = "Image not available.";

export type SignedPhotoUrls = { previewUrl: string | null; thumbUrl: string | null };

async function signTogether(paths: string[]): Promise<Map<string, string>> {
  const signed = new Map<string, string>();
  if (paths.length === 0) return signed;
  const { data, error } = await createAdminClient()
    .storage.from(TREATMENT_IMAGES_BUCKET)
    .createSignedUrls(paths, TREATMENT_IMAGE_SIGNED_URL_TTL_SECONDS);
  if (error || !data) return signed;
  for (const item of data) {
    if (item.path && item.signedUrl && !item.error) signed.set(item.path, item.signedUrl);
  }
  return signed;
}

export async function signTreatmentImagesTogether(
  studioId: string,
  input: { clientId: string; imageIds: string[] },
  alertRoute: string,
): Promise<Map<string, SignedPhotoUrls>> {
  const urls = new Map<string, SignedPhotoUrls>();
  if (input.imageIds.length === 0) return urls;
  const alerts: Array<Promise<void>> = [];
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("treatment_images")
      .select("id, storage_bucket, storage_path, studio_id, client_id")
      .eq("studio_id", studioId)
      .eq("client_id", input.clientId)
      .in("id", input.imageIds)
      .is("deleted_at", null);
    if (error) throw new Error(`db_error:${dbErrorCode(error)}`);

    const verified: Array<{ id: string; path: string }> = [];
    for (const row of data ?? []) {
      const pathCheck = validateTreatmentImagePath({
        expectedStudioId: studioId,
        rowStudioId: row.studio_id,
        rowClientId: input.clientId,
        storageBucket: row.storage_bucket,
        storagePath: row.storage_path,
      });
      if (pathCheck.ok) {
        verified.push({ id: row.id, path: row.storage_path });
        continue;
      }
      alerts.push(recordOpsAlert({
        severity: "critical",
        event: "treatment_image_sign_rejected_invalid_path",
        message: `signer rejected row: ${pathCheck.reason}`,
        studioId,
        route: alertRoute,
        safeDetails: { imageId: row.id, reason: pathCheck.reason },
      }));
    }

    const originals = await signTogether(verified.map((v) => v.path));
    // Security: a thumbnail is signed only after its own original was signed.
    const thumbPaths = new Map(
      verified.flatMap((v) => {
        const thumbPath = originals.has(v.path) ? buildTreatmentImageThumbPath(v.path) : null;
        return thumbPath ? [[v.id, thumbPath] as const] : [];
      }),
    );
    for (const v of verified) {
      const previewUrl = originals.get(v.path) ?? null;
      urls.set(v.id, { previewUrl, thumbUrl: null });
      if (previewUrl) continue;
      alerts.push(recordOpsAlert({
        severity: "warning",
        event: "treatment_image_sign_failed",
        message: "Treatment image signed-URL creation failed.",
        studioId,
        route: alertRoute,
        safeDetails: { imageId: v.id, bucket: TREATMENT_IMAGES_BUCKET },
      }));
    }
    const thumbs = await signTogether([...thumbPaths.values()]);
    for (const [id, thumbPath] of thumbPaths) {
      urls.set(id, { previewUrl: urls.get(id)?.previewUrl ?? null, thumbUrl: thumbs.get(thumbPath) ?? null });
    }
  } catch {
    // Constraint: a failed read or signing call shows photos without pictures, never a broken tab.
  }
  await Promise.allSettled(alerts);
  return urls;
}

export async function signVisitPortraits(
  studioId: string,
  byClient: ReadonlyMap<string, string>,
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (!clientPortraitEnabled() || byClient.size === 0) return result;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("treatment_images")
      .select("id, studio_id, client_id, storage_bucket, storage_path")
      .eq("studio_id", studioId)
      .in("client_id", [...byClient.keys()])
      .in("id", [...byClient.values()])
      .is("session_id", null)
      .is("session_block_id", null)
      .is("deleted_at", null);
    if (error || !data) return result;
    const verified = new Map<string, string>();
    for (const row of data) {
      // Security: the two IN filters do not guarantee the original client and portrait pair.
      if (byClient.get(row.client_id) !== row.id) continue;
      if (!validateTreatmentImagePath({
        expectedStudioId: studioId, rowStudioId: row.studio_id, rowClientId: row.client_id,
        storageBucket: row.storage_bucket, storagePath: row.storage_path,
      }).ok) continue;
      verified.set(row.client_id, row.storage_path);
    }
    const originals = await signTogether([...verified.values()]);
    const paths = new Map<string, string>();
    for (const [client, path] of verified) {
      if (!originals.has(path)) continue;
      const thumb = buildTreatmentImageThumbPath(path);
      if (thumb) paths.set(client, thumb);
    }
    const thumbs = await signTogether([...paths.values()]);
    for (const [client, path] of paths) {
      const url = thumbs.get(path);
      if (url) result.set(client, url);
    }
  } catch {
    return new Map();
  }
  return result;
}

export async function signTreatmentImageUrl(
  studioId: string,
  input: {
    imageId: string;
    clientId?: string;
    variant?: "original" | "thumb";
  },
  alertRoute = "/clients/[id]/images",
): Promise<SignedUrlResult> {
  const refused: SignedUrlResult = { ok: false, error: IMAGE_NOT_AVAILABLE };
  try {
    const supabase = await createClient();
    let query = supabase
      .from("treatment_images")
      .select("storage_bucket, storage_path, studio_id, client_id")
      .eq("id", input.imageId)
      .eq("studio_id", studioId)
      .is("deleted_at", null);
    if (input.clientId !== undefined) query = query.eq("client_id", input.clientId);
    const { data: row, error } = await query.maybeSingle();
    if (error) throw new Error(`db_error:${dbErrorCode(error)}`);
    if (!row) return refused;

    const pathCheck = validateTreatmentImagePath({
      expectedStudioId: studioId,
      rowStudioId: row.studio_id,
      rowClientId: input.clientId ?? row.client_id,
      storageBucket: row.storage_bucket,
      storagePath: row.storage_path,
    });
    if (!pathCheck.ok) {
      await recordOpsAlert({
        severity: "critical",
        event: "treatment_image_sign_rejected_invalid_path",
        message: `signer rejected row: ${pathCheck.reason}`,
        studioId,
        route: alertRoute,
        safeDetails: { imageId: input.imageId, reason: pathCheck.reason },
      });
      return refused;
    }

    const admin = createAdminClient();
    if (input.variant === "thumb") {
      const { data: original, error: originalErr } = await admin.storage
        .from(row.storage_bucket)
        .createSignedUrl(row.storage_path, TREATMENT_IMAGE_SIGNED_URL_TTL_SECONDS);
      if (originalErr || !original?.signedUrl) return refused;
      const thumbPath = buildTreatmentImageThumbPath(row.storage_path);
      if (!thumbPath) return refused;
      const { data: thumb, error: thumbErr } = await admin.storage
        .from(row.storage_bucket)
        .createSignedUrl(thumbPath, TREATMENT_IMAGE_SIGNED_URL_TTL_SECONDS);
      if (thumbErr || !thumb?.signedUrl) return refused;
      return { ok: true, url: thumb.signedUrl };
    }
    const { data: signed, error: signErr } = await admin.storage
      .from(row.storage_bucket)
      .createSignedUrl(row.storage_path, TREATMENT_IMAGE_SIGNED_URL_TTL_SECONDS);
    if (signErr || !signed?.signedUrl) {
      await recordOpsAlert({
        severity: "warning",
        event: "treatment_image_sign_failed",
        message: "Treatment image signed-URL creation failed.",
        studioId,
        route: alertRoute,
        safeDetails: { imageId: input.imageId, bucket: row.storage_bucket },
      });
      return refused;
    }
    return { ok: true, url: signed.signedUrl };
  } catch {
    return refused;
  }
}
