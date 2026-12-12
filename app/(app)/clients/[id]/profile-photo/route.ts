import { createClient } from "@/lib/supabase/server";
import { photoResponse, profilePhotoEnabled, validPhotoPath } from "@/lib/portal/profile-photo";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!profilePhotoEnabled()) return photoResponse();
  const { id } = await params;
  // Security: 0375 RLS requires an active owner/practitioner, studio switch and current consent.
  const { data, error } = await (await createClient()).from("client_id_photos")
    .select("studio_id, storage_path").eq("client_id", id).maybeSingle();
  return photoResponse(!error && data && validPhotoPath(data.storage_path, data.studio_id, id) ? data.storage_path : null);
}
