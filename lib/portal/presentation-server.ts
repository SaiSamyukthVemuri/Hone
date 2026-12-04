import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { dbErrorCode } from "@/lib/logging/error-class";
import { resolvePortalPresentation, type PortalPresentation, type PortalPresentationRead } from "./presentation";

/**
 * The portal route passes its resolved session's studio. Never read drafts through the portal client.
 * Returns the new portal's copy, or null when the owner switched the studio to the classic portal.
 */
export async function getPublishedPortalPresentation(studioId: string): Promise<PortalPresentation | null> {
  let read: PortalPresentationRead;
  try {
    const { data, error } = await createAdminClient().from("studio_portal_presentations")
      .select("published,classic").eq("studio_id", studioId).maybeSingle();
    if (error) throw error;
    read = data ? { kind: "row", published: data.published, classic: data.classic === true } : { kind: "missing" };
  } catch (error) {
    read = { kind: "failed", code: dbErrorCode(error) };
  }
  return resolvePortalPresentation(read);
}
