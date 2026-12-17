import "server-only";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import {
  TREATMENT_IMAGES_BUCKET,
  TREATMENT_IMAGE_SIGNED_URL_TTL_SECONDS,
  buildTreatmentImageThumbPath,
  validateTreatmentImagePath,
} from "@/lib/images/treatment-images";

export type ClientPortraitUrls = { url: string; thumbUrl: string | null };

export async function signedClientPortraitUrl(input: {
  studioId: string;
  clientId: string;
  portraitImageId: string | null | undefined;
}): Promise<ClientPortraitUrls | null> {
  if (!input.portraitImageId) return null;
  try {
    const supabase = await createClient();
    const { data: row, error } = await supabase
      .from("treatment_images")
      .select("studio_id, client_id, storage_bucket, storage_path")
      .eq("id", input.portraitImageId)
      .eq("studio_id", input.studioId)
      .eq("client_id", input.clientId)
      .is("session_id", null)
      .is("session_block_id", null)
      .is("deleted_at", null)
      .maybeSingle();
    if (error || !row) return null;
    const ok = validateTreatmentImagePath({
      expectedStudioId: input.studioId,
      rowStudioId: row.studio_id,
      rowClientId: row.client_id,
      storageBucket: row.storage_bucket,
      storagePath: row.storage_path,
    }).ok;
    if (!ok) return null;
    const storage = createAdminClient().storage.from(TREATMENT_IMAGES_BUCKET);
    const { data } = await storage.createSignedUrl(row.storage_path, TREATMENT_IMAGE_SIGNED_URL_TTL_SECONDS);
    if (!data?.signedUrl) return null;
    let thumbUrl: string | null = null;
    const thumbPath = buildTreatmentImageThumbPath(row.storage_path);
    if (thumbPath) {
      try {
        const t = await storage.createSignedUrl(thumbPath, TREATMENT_IMAGE_SIGNED_URL_TTL_SECONDS);
        thumbUrl = t.data?.signedUrl ?? null;
      } catch {
        thumbUrl = null;
      }
    }
    return { url: data.signedUrl, thumbUrl };
  } catch {
    return null;
  }
}
