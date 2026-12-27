import { privateJson as json, requestViewer } from "@/lib/notifications/request-viewer";
import { readTreating } from "@/lib/sounds/treating";

export const dynamic = "force-dynamic";

export async function GET() {
  const { supabase, identity, refused } = await requestViewer();
  if (refused) return refused;
  return json(200, { treating: await readTreating(supabase, identity.studio.id, identity.practitioner.id) });
}
