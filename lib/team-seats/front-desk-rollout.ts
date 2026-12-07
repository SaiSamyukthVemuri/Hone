import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";

export const FRONT_DESK_ROLLOUT_KEY = "front_desk";

export async function readReceptionistInvites(studioId: string): Promise<"available" | "off" | "unknown"> {
  try {
    const { data, error } = await createAdminClient().rpc("platform_rollout_enabled_for", { p_key: FRONT_DESK_ROLLOUT_KEY, p_studio: studioId });
    if (error || typeof data !== "boolean") return "unknown";
    return data ? "available" : "off";
  } catch {
    return "unknown";
  }
}
