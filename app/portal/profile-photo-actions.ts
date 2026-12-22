"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { requirePortalSessionForAction } from "@/lib/portal/session";
import { encodeProfileImage } from "@/lib/portal/profile-image";
import { drainProfilePhotos, PHOTO_BUCKET, photoCommand, photoScope, profilePhotoEnabled } from "@/lib/portal/profile-photo";

export async function changeProfilePhoto(form: FormData) {
  const auth = await requirePortalSessionForAction("Please sign in again.");
  if (!auth.ok) return { error: auth.error };
  const { session } = auth;
  const failure = { error: "We couldn’t confirm the photo change. Reload your profile to check." };
  if (!profilePhotoEnabled() || form.get("scope") !== photoScope(session)) return failure;
  try {
    if (form.get("operation") === "withdraw") {
      if (!(await photoCommand(session, "withdraw"))?.ok) return failure;
    } else {
      const version = form.get("version");
      const hash = form.get("hash");
      if (form.get("consent") !== "yes" || typeof version !== "string" || typeof hash !== "string") {
        return { error: "Confirm the photo permission to continue." };
      }
      const file = form.get("image");
      const bytes = file instanceof File && await encodeProfileImage(file);
      if (!bytes) return { error: "Choose a JPEG, PNG or WebP up to 8 MB." };
      const grant = { p_version: version, p_hash: hash };
      const start = Date.now();
      const path = (await photoCommand(session, "reserve", grant))?.path;
      if (!path || Date.now() - start > 60_000) return failure;
      const result = await createAdminClient().storage.from(PHOTO_BUCKET)
        .upload(path, bytes, { contentType: "image/webp", upsert: false, cacheControl: "0" });
      if (result.error) return failure;
      if (!(await photoCommand(session, "commit", { ...grant, p_path: path, p_bytes: bytes.length }))?.ok) return failure;
    }
    after(() => {
      revalidatePath("/portal");
      revalidatePath(`/clients/${session.clientId}`);
    });
    await drainProfilePhotos({ pages: 1 }).catch(() => undefined);
    return { error: null };
  } catch {
    return failure;
  }
}
