import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { setSelectedStudioId } from "@/lib/supabase/selected-studio";
import { isActiveStudioOwner, STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";
import { OPEN_STUDIO_NEXT } from "@/lib/auth/return-to";

export async function GET(request: Request): Promise<never> {
  const params = new URL(request.url).searchParams;
  const studioId = params.get("studio") ?? "";
  const landing = OPEN_STUDIO_NEXT.find((page) => page === params.get("next")) ?? "/dashboard";
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect("/login");
  if (!STUDIO_ID_SHAPE.test(studioId)) redirect("/dashboard");
  if (await isActiveStudioOwner(db, user.id, studioId)) {
    await setSelectedStudioId(studioId);
    redirect(landing);
  }
  const { data: pending, error } = await db.rpc("my_pending_invitation");
  if (!error && (pending as { status?: string } | null)?.status === "ok") redirect("/accept-invitation?studio=" + studioId);
  redirect("/dashboard");
}
