import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { recordOpsAlert } from "@/lib/ops/alerts";
import {
  TREATMENT_IMAGE_SIGNED_URL_TTL_SECONDS,
  validateTreatmentImagePath,
  buildTreatmentImageThumbPath,
} from "@/lib/images/treatment-images";
import { dbErrorCode } from "@/lib/logging/error-class";

export type SignedUrlResult = { ok: true; url: string } | { ok: false; error: string };

export const IMAGE_NOT_AVAILABLE = "Image not available.";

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
