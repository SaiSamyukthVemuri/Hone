import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { PHOTO_BUCKET, validPhotoPath } from "@/lib/portal/profile-photo";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ clientId: string }> }) {
  const { studio, practitioner } = await getCurrentPractitionerWithStudio();
  const { clientId } = await context.params;
  const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
  const absent = () => new Response(null, { status: 404, headers });
  if (process.env.HONE_STAFF_ID_PHOTOS_ENABLED !== "true" ||
      !["owner", "practitioner"].includes(practitioner.role) ||
      !/^[0-9a-f-]{36}$/i.test(clientId)) return absent();

  const db = await createClient();
  const current = () => db.from("client_id_photos").select("storage_path")
    .eq("studio_id", studio.id).eq("client_id", clientId).maybeSingle();
  const row = await current();
  const path = row.data?.storage_path;
  if (row.error || !path || !validPhotoPath(path, studio.id, clientId)) return absent();
  const { data, error } = await createAdminClient().storage.from(PHOTO_BUCKET).download(path);
  if (error || !data) return absent();
  // Constraint: Consent may have been withdrawn while Storage was reading the object.
  const latest = await current();
  if (latest.error || latest.data?.storage_path !== path) return absent();
  return new Response(data, { headers: { ...headers, "Content-Type": "image/webp" } });
}
