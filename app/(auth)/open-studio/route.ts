import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { openStudio } from "@/lib/studio/open-studio";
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
  redirect(await openStudio(db, user.id, studioId, landing));
}
