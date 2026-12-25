import "server-only";
import { dbErrorCode } from "@/lib/logging/error-class";
import { createAdminClient } from "@/lib/supabase/admin-server";

// Security: call this only with the id of the signed-in person. It names a studio that Hone closed on them.
export async function closedStudioName(userId: string): Promise<string | null> {
  const { data, error } = await createAdminClient().rpc("closed_studio_of_person", { p_user: userId });
  if (error) {
    console.error(JSON.stringify({ event: "closed_studio_read_failed", code: dbErrorCode(error), timestamp: new Date().toISOString() }));
    return null;
  }
  return typeof data === "string" ? data : null;
}
