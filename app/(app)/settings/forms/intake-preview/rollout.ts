import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";

export const INTAKE_CUSTOMIZATION_ROLLOUT = "intake_customization";

export async function intakeCustomizationFor(studioId: string): Promise<boolean> {
  try {
    const { data, error } = await createAdminClient().rpc("platform_rollout_enabled_for", {
      p_key: INTAKE_CUSTOMIZATION_ROLLOUT,
      p_studio: studioId,
    });
    return !error && data === true;
  } catch {
    return false;
  }
}
