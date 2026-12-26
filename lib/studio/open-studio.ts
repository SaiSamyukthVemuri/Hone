import "server-only";
import { setSelectedStudioId } from "@/lib/supabase/selected-studio";
import { isActiveStudioOwner, STUDIO_ID_SHAPE } from "./owned-studio";

type Db = {
  from: (table: string) => unknown;
  rpc: (fn: "my_pending_invitation") => PromiseLike<{ data: unknown; error: unknown }>;
};

// Constraint: a server action calls this itself. Next drops the cookie of a route that an action redirects to.
export async function openStudio(db: Db, userId: string, studioId: string, landing = "/dashboard"): Promise<string> {
  if (!STUDIO_ID_SHAPE.test(studioId)) return "/dashboard";
  if (await isActiveStudioOwner(db, userId, studioId)) {
    await setSelectedStudioId(studioId);
    return landing;
  }
  const { data: pending, error } = await db.rpc("my_pending_invitation");
  if (!error && (pending as { status?: string } | null)?.status === "ok") return "/accept-invitation?studio=" + studioId;
  return "/dashboard";
}
