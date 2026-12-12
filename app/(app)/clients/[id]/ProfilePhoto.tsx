import { profilePhotoEnabled } from "@/lib/portal/profile-photo";
import { createClient } from "@/lib/supabase/server";

export async function ProfilePhoto({ studioId, clientId }: { studioId: string; clientId: string }) {
  if (!profilePhotoEnabled()) return null;
  const { data, error } = await (await createClient()).from("client_id_photos")
    .select("updated_at").eq("studio_id", studioId).eq("client_id", clientId).maybeSingle();
  if (error || !data) return null;
  // eslint-disable-next-line @next/next/no-img-element -- no caching or proxying private photos
  return <img alt="" src={`/clients/${clientId}/profile-photo?v=${encodeURIComponent(data.updated_at)}`} className="absolute inset-0 size-full rounded-full object-cover" />;
}
