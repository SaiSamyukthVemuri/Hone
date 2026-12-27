import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

const headers = { "Cache-Control": "private, no-store" };

// Constraint: Read the visible page in one batch. Client identifiers stay out of the query string.
export async function POST(request: Request) {
  const { studio, practitioner } = await getCurrentPractitionerWithStudio();
  const unavailable = () => Response.json(null, { headers });
  if (process.env.HONE_STAFF_ID_PHOTOS_ENABLED !== "true" ||
      !["owner", "practitioner"].includes(practitioner.role) ||
      request.headers.get("content-type") !== "application/json") return unavailable();

  const ids: unknown = await request.json().catch(() => null);
  if (!Array.isArray(ids) || !ids.length || ids.length > 100 ||
      !ids.every(id => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id))) return unavailable();

  const db = await createClient();
  const scope = { p_studio_id: studio.id };
  const [enabled, wording, photos] = await Promise.all([
    db.rpc("client_id_photo_enabled", scope),
    db.rpc("client_id_photo_wording_current", scope),
    db.from("client_id_photos").select("client_id, updated_at").eq("studio_id", studio.id).in("client_id", ids),
  ]);
  if (enabled.error || enabled.data !== true || photos.error) return unavailable();
  return Response.json({
    wording: wording.error ? null : wording.data?.[0] ?? null,
    versions: Object.fromEntries((photos.data ?? []).map(p => [p.client_id, p.updated_at])),
  }, { headers });
}
