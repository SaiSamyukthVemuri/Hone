import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";


export const FRONT_DESK_ROLLOUT_KEY = "front_desk";

export async function frontDeskSwitchOnForAny(ownStudioIds: readonly string[]): Promise<boolean | null> {
  if (ownStudioIds.length === 0) return false;
  try {
    const admin = createAdminClient();
    for (const studioId of ownStudioIds) {
      const { data, error } = await admin.rpc("platform_rollout_enabled_for", { p_key: FRONT_DESK_ROLLOUT_KEY, p_studio: studioId });
      if (error || typeof data !== "boolean") return null;
      if (data) return true;
    }
    return false;
  } catch {
    return null;
  }
}
