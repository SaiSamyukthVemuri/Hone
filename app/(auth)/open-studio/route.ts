import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { setSelectedStudioId } from "@/lib/supabase/selected-studio";
import { isActiveStudioOwner, STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";
import { OPEN_STUDIO_NEXT } from "@/lib/auth/return-to";

// #1878 (Codex P2 4818914158): the Welcome to Hone email names ONE studio, and an owner may own several. A link cannot post
// a form, so this GET opens the named studio: it selects it ONLY for its active owner (the same RLS-scoped check as the
// signup choice) and shows the Dashboard. Everyone else lands on the Dashboard with the selection unchanged, where the
// usual gates decide. An owner who has not accepted their invitation yet is sent to accept it, carrying the studio so the
// acceptance can come back here. The id is a destination, never authority: nothing is read or written for anyone but its
// owner. The middleware exempts this exact path from the studio gate (not from sign-in), like /accept-invitation.
//
// #1878 (Codex P2 4819147929): a subscription email opens the billed studio's subscription page with
// `next=/settings/subscription`. `next` is an allowlist (OPEN_STUDIO_NEXT): the owner is sent to the allowlist's own
// constant, never to the visitor's text, and anything else is dropped for the Dashboard. It applies only once ownership
// is confirmed; every other outcome below ignores it.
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
  // Not its owner (yet). A pending owner invitation goes to acceptance; a failed read is not an invitation, so it and
  // everything else land on the Dashboard with the selection unchanged.
  const { data: pending, error } = await db.rpc("my_pending_invitation");
  if (!error && (pending as { status?: string } | null)?.status === "ok") redirect("/accept-invitation?studio=" + studioId);
  redirect("/dashboard");
}
