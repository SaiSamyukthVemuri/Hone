"use server";

import { revalidatePath } from "next/cache";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { encodeProfileImage } from "@/lib/portal/profile-image";
import { drainProfilePhotos, PHOTO_BUCKET, validPhotoPath } from "@/lib/portal/profile-photo";

export async function changeClientIdPhoto(form: FormData) {
  const { studio, practitioner } = await getCurrentPractitionerWithStudio();
  const id = form.get("client");
  const operation = form.get("operation");
  const failure = { error: "Could not confirm the photo change. Reload and try again." };
  if (process.env.HONE_STAFF_ID_PHOTOS_ENABLED !== "true" ||
      !["owner", "practitioner"].includes(practitioner.role) ||
      typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return failure;
  try {
    const db = await createClient();
    const client = await db.from("clients").select("id").eq("studio_id", studio.id)
      .eq("id", id).is("archived_at", null).maybeSingle();
    if (client.error || !client.data) return failure;
    const args = { p_client_id: id };
    if (operation === "withdraw") {
      const result = await db.rpc("withdraw_client_id_photo_consent", args);
      if (result.error || result.data !== true) return failure;
    } else if (operation === "remove") {
      const result = await db.rpc("remove_client_id_photo", args);
      if (result.error || result.data !== true) return failure;
    } else if (operation === "save") {
      const file = form.get("image");
      const version = form.get("version");
      const hash = form.get("hash");
      if (form.get("permission") !== "yes" || typeof version !== "string" || typeof hash !== "string") {
        return { error: "Confirm the client's in-person permission first." };
      }
      const bytes = file instanceof File && await encodeProfileImage(file);
      if (!bytes) return { error: "Choose a JPEG, PNG or WebP image up to 8 MB." };
      const grant = await db.rpc("record_client_id_photo_consent", {
        ...args, p_wording_version: version, p_wording_sha256: hash,
        p_channel: "in_person", p_provided_by: "client",
      });
      if (grant.error || !grant.data) return failure;
      const start = Date.now();
      const { data: path, error } = await db.rpc("reserve_client_id_photo_path", args);
      if (error || typeof path !== "string" || !validPhotoPath(path, studio.id, id) ||
          Date.now() - start > 60_000) return failure;
      const upload = await createAdminClient().storage.from(PHOTO_BUCKET)
        .upload(path, bytes, { upsert: false, contentType: "image/webp", cacheControl: "0" });
      if (upload.error) return failure;
      const saved = await db.rpc("set_client_id_photo", {
        ...args, p_storage_path: path, p_byte_size: bytes.length, p_width: 384, p_height: 384,
      });
      if (saved.error || saved.data !== id) return failure;
    } else return failure;
    revalidatePath("/clients");
    revalidatePath(`/clients/${id}`);
    revalidatePath("/calendar");
    await drainProfilePhotos().catch(() => undefined);
    return { error: null };
  } catch {
    return failure;
  }
}
